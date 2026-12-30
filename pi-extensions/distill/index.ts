// Removes exploration from the context once its conclusions are known.
//
// The model calls the `distill` tool with notes to self.  The calls of bash,
// grep, find and ls, and their output, then leave the context, and the notes
// come back as a summary, in a message.  The session file and the UI keep all.
// With /distill, the user asks the model for that call.
//
// Design (README.md has the reasons, the rejected options and the findings):
//
// - scan.ts decides what is removed, deliver.ts makes the entries for it, and
//   request.ts has the request of /distill, note.ts the note that tells the
//   model when there is enough to remove, and display.ts what the user sees.
//   This file connects them to Pi.
// - A tool cannot edit the context.  `execute` stores the targets and the notes
//   in the `details` of its result, and the `turn_end` handler of the same
//   response returns the entries, which Pi applies before the next request.
// - Nothing is held in memory between the two: a turn that is interrupted
//   leaves nothing behind that a later turn could apply.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ContextEditEntryDraft,
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	TurnEndEvent,
	TurnEndEventResult,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { deliver } from "./deliver.ts";
import { reminder, renderRequest, report, tooSmall } from "./display.ts";
import { appendNote, makeNote } from "./note.ts";
import { findRequest, makeRequest, MIN_BYTES, REQUEST_TYPE } from "./request.ts";
import { type Scan, scanContext } from "./scan.ts";

const TOOL = "distill";

// The tools whose calls are removed.  The texts for the model name them too.
// A tool belongs here when its output is of no use once its conclusion is known.
const REMOVABLE = ["bash", "grep", "find", "ls"];

// The tool whose results get the note for the model.  It is one of REMOVABLE,
// so that a distillation removes the notes.
const NOTED = "bash";

// en-GB has no comma before the last name.
const ALL_OF_THEM = new Intl.ListFormat("en-GB", { type: "conjunction" }).format(REMOVABLE);

const DESCRIPTION =
	`Remove all earlier ${ALL_OF_THEM} calls from the context, with their output and your text and thinking ` +
	"in the same responses, and keep notes to self in their place. User messages, answers without tool calls, " +
	"results of read, and write and edit calls on files that exist are kept.";

const NOTES =
	"Notes to self: only you use them, so be terse and write no prose for the user. " +
	"(1) Every file that the removed commands created, changed or deleted, with what changed, and other effects such " +
	"as Git operations. Say which results of read are now out of date. " +
	"(2) What you still need from the output and from your thinking: conclusions, paths, line numbers, exact names " +
	"and values, commands worth running again. When one bash call ran several commands, cover each of them.";

const SNIPPET = "Remove earlier command and search output from the context, keeping your notes";

// Adjusted from test runs (README.md, "Findings on models").  Sent with every
// request, so they stay short.
//
// - The size is not for the model to judge: the note has it (note.ts).  With
//   a number of calls in these texts, a model that follows rules to the letter
//   (GPT) distilled each lookup of 2KB, and others let 90KB accumulate.
// - "Do not distill when your next step uses the output" is too strong: Haiku
//   then never distills.
// - "Only before you start on something else": with "when your goal is
//   reached", GPT and Gemini distilled at the first note, in the middle of an
//   investigation (README.md, "The size note").
// - Test a change with several models (README.md, "Testing a change of the
//   texts").
const GUIDELINES = [
	"distill costs a request, so it is only for a large amount of output. " +
		`A note at the end of a ${NOTED} result, "[distill: ...]", tells you when there is that much, and how much. ` +
		"Without such a note in the context, do not call distill unless the user asks.",
	"With such a note, go on while your next call continues the same investigation or change. " +
		"Call distill one time, alone in a response, only before you start on something else, write, edit or answer. " +
		"Put in its notes what the next steps need.",
	"distill removes those calls for good: its notes are all that you will know of them. " +
		"Do not repeat in them what is kept.",
];

// The part of the `details` that `turn_end` needs.
const DETAILS = Type.Object({
	notes: Type.String(),
	request: Type.Optional(Type.String()), // The entry of the request of /distill.
	calls: Type.Number(),
	tools: Type.Array(Type.String()),
	targets: Type.Array(
		Type.Object({
			entry: Type.String(),
			action: Type.Union([Type.Literal("omit"), Type.Literal("blank")]),
		}),
	),
});

export default function distillExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: TOOL,
		label: "Distill",
		description: DESCRIPTION,
		promptSnippet: SNIPPET,
		promptGuidelines: GUIDELINES,
		parameters: Type.Object({ notes: Type.String({ description: NOTES }) }),

		async execute(_toolCallId, { notes }, _signal, _onUpdate, ctx) {
			const scan = scanSession(ctx);
			const request = findRequest(ctx.sessionManager.buildContextEntries());
			return {
				content: [{ type: "text", text: report(scan) }],
				details: { ...scan, notes, ...(request === undefined ? {} : { request }) },
				// The user asked for a distillation only, so no request follows.
				terminate: request !== undefined,
			};
		},
	});

	pi.registerCommand("distill", {
		description: "Have the model replace its earlier command and search output with notes",
		async handler(_args: string, ctx: ExtensionCommandContext) {
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the end of the response, then use /distill", "warning");
				return;
			}
			const scan = scanSession(ctx);
			if (scan.bytes < MIN_BYTES) {
				ctx.ui.notify(tooSmall(scan), "info");
				return;
			}
			pi.sendMessage({ customType: REQUEST_TYPE, content: makeRequest(ALL_OF_THEM), display: true }, { triggerTurn: true });
			// As for a prompt: in print mode, Pi goes on when the command returns.
			await ctx.waitForIdle();
		},
	});

	pi.registerMessageRenderer(REQUEST_TYPE, (message, options, theme) =>
		typeof message.content === "string" ? renderRequest(theme, options, message.content) : undefined,
	);

	pi.on("turn_end", async (event, ctx) => applyDistillation(event) ?? addNote(event, ctx));

	// Each moment when the context has changed.  A scan takes less than 2 ms in
	// a session of 1.4 MB.
	pi.on("session_start", async (_event, ctx) => remind(ctx));
	pi.on("session_tree", async (_event, ctx) => remind(ctx));
	pi.on("session_compact", async (_event, ctx) => remind(ctx));
	pi.on("turn_start", async (_event, ctx) => remind(ctx));
	pi.on("agent_settled", async (_event, ctx) => remind(ctx));
}

function scanSession(ctx: ExtensionContext): Scan {
	return scanContext(REMOVABLE, (p) => fileExists(ctx.cwd, p), ctx.sessionManager.buildContextEntries());
}

// Show in the footer how much /distill would remove.
function remind(ctx: ExtensionContext): void {
	if (ctx.hasUI) ctx.ui.setStatus(TOOL, reminder(ctx.ui.theme, scanSession(ctx)));
}

function applyDistillation(event: TurnEndEvent): TurnEndEventResult | undefined {
	const distillations = event.toolResults.flatMap((r) => {
		const details: unknown = r.details;
		return r.toolName === TOOL && Value.Check(DETAILS, details) && details.targets.length > 0 ? [details] : [];
	});
	const [first] = distillations;
	if (first === undefined) return undefined;

	// Several calls in one response made the same scan, each with its notes.
	const notes = distillations.map((d) => d.notes).join("\n\n");
	const alone = event.toolResults.every((r) => r.toolName === TOOL);
	const own = alone ? [event.messageEntryId, ...event.toolResultEntryIds] : [];
	const entries = deliver(first.request, own, first.targets, first.calls, first.tools, notes);
	return { entries: [...event.entries, ...entries] };
}

// Tell the model how much a distillation would remove, when it is time to.
//
// The note goes on the last `bash` result of the response, with an edit: only
// here are all results of the response known, in the order of their calls.
// The result was not sent yet, so the edit costs nothing in the cache.
function addNote(event: TurnEndEvent, ctx: ExtensionContext): TurnEndEventResult | undefined {
	const i = event.toolResults.findLastIndex((r) => r.toolName === NOTED);
	const result = event.toolResults[i];
	const target = event.toolResultEntryIds[i];
	if (result === undefined || target === undefined) return undefined;

	const note = makeNote(scanSession(ctx));
	if (note === undefined) return undefined;
	const edit: ContextEditEntryDraft = {
		type: "context_edit",
		targetId: target,
		replacement: { content: appendNote(result.content, note) },
	};
	return { entries: [...event.entries, edit] };
}

// Tell whether the path that a `write` or `edit` was given names a file, with
// the rules of these tools: `~`, file URLs, and paths relative to `cwd`.
function fileExists(cwd: string, written: string): boolean {
	const expanded = written.startsWith("file://")
		? fileURLToPath(written)
		: written.replace(/^~(?=\/|$)/, homedir());
	return existsSync(path.resolve(cwd, expanded));
}
