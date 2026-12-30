// What a distillation adds to the session: the edits that remove the targets
// of the scan, and the notes of the model, as a message.
//
// Design (README.md, "Findings on models"): the notes are not left in the `distill` call.
// Once the other calls are gone, a model takes its own statements without a
// visible source for invented.  It does trust the same notes in the form that
// Pi gives to the summary of /compact: a user message, about earlier history.
// The message says that it is from the harness: a model may take a statement
// of the user for a claim that it must check.
//
// This file imports types only, so that `node --test` can run it without Pi.
import type { ContextEditEntryDraft, CustomMessageEntryDraft } from "@earendil-works/pi-coding-agent";
import { NOTICE, type Target } from "./scan.ts";

export const MESSAGE_TYPE = "distill";

// Make the entries for `targets` and `notes`.
//
// `calls` is the number of tool calls that the targets remove, and `tools` has
// the names of their tools.  The message tells them to the model.
//
// `request` is the id of the request of /distill, when the user asked for this.
// It goes too: a model that still sees it may follow it again.
//
// `own` has the ids of the response that holds the `distill` call and of its
// results, or nothing when that response must stay because of another call.
export function deliver(
	request: string | undefined,
	own: readonly string[],
	targets: readonly Target[],
	calls: number,
	tools: readonly string[],
	notes: string,
): (ContextEditEntryDraft | CustomMessageEntryDraft)[] {
	const asked = request === undefined ? [] : [request];
	const omitted = [...asked, ...own].map((entry): Target => ({ entry, action: "omit" }));
	const edits = [...targets, ...omitted].map(
		({ entry, action }): ContextEditEntryDraft => ({
			type: "context_edit",
			targetId: entry,
			replacement: action === "omit" ? null : { content: NOTICE },
		}),
	);
	const removed = `${calls} earlier tool ${calls === 1 ? "call" : "calls"} of yours (${tools.join(", ")})`;
	const content = summary(request === undefined ? CONTINUE : WAIT, removed, notes);
	return [...edits, { type: "custom_message", customType: MESSAGE_TYPE, content, display: false }];
}

// The model distilled in the middle of its work.
const CONTINUE = "Go on with the next step of the task.";

// The user asked with /distill: the run ends, and the next prompt comes after
// this message.
const WAIT = "The user asked for it with /distill. It is not a task: only do what the user asks for next.";

// Each sentence is there because of a test run (README.md, "Findings on
// models" and "The size note"):
//
// - "From the harness, not from the user", and "your notes": GPT took the
//   summary for a claim of the user, and made a whole investigation again to
//   check it, four times.
// - "And the distill call itself": a model that was asked to call distill
//   calls it again, because it sees no such call.
// - The number of calls: without it, the edits that stay have nothing before
//   them, and Gemini then wrote more edits without commands.
// - "From their real output" and "do not run commands only to check": GPT
//   made the check of its edits again after each distillation, up to ten times.
// - "Is not known to you": Gemini reported results of commands that it did
//   not run.
// - A list of the removed calls is not added: it changed nothing.
function summary(ending: string, removed: string, notes: string): string {
	return [
		"This message is from the harness, not from the user.",
		"",
		`You called the distill tool. The harness then removed ${removed} from this conversation, with their output, ` +
			"and the distill call itself. You made these calls, and you wrote these notes from their real output:",
		"",
		"<notes>",
		notes,
		"</notes>",
		"",
		"The work that the notes report is done: do not do it again, and do not run commands only to check it. " +
			"A result that is not in the notes or in this conversation is not known to you: run a command to get it. " +
			ending,
	].join("\n");
}
