// The scan: which entries of the context a distillation removes.
//
// Design (README.md, "Decisions"):
//
// - It keeps no state and has no effect. The session entries tell everything,
//   so /tree, /fork and /resume need no special care.
// - Its input is what Pi's buildContextEntries() returns: the entries that are
//   still in the context after a compaction, with the edits made to them.
// - The name of the tool decides (`removable`), never the content of a command: one bash call
//   often holds many commands of different kinds.
// - A response goes as a whole, with all its results, or it stays as a whole.
//   A call without its result, or the reverse, is an error for the providers.
// - The notes for the model (note.ts) are in results that a distillation
//   removes.  The scan finds the latest one, so that nothing must be held in
//   memory to tell how much was added since.
// - This file imports types only, so that `node --test` can run it without Pi.
import type { ImageContent, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import type { ContextEditEntry, SessionEntry } from "@earendil-works/pi-coding-agent";

// Replaces the result of a removable call when its response must stay.
export const NOTICE = "[Removed by distill]";

// The start of a note for the model, which is the last line of a result.
export const NOTE_START = "[distill: ";

// What a distillation does to one entry of the session.
export type Target =
	| { entry: string; action: "omit" } // A context_edit with `replacement: null`.
	| { entry: string; action: "blank" }; // A context_edit with NOTICE as replacement.

export type Scan = {
	targets: Target[];
	calls: number; // The tool calls whose output is removed.
	tools: string[]; // The names of their tools, each one time.
	bytes: number; // The size of what leaves the context, without images.
	noted: number; // What `bytes` was when the latest note was added, or 0 without a note.
};

type Block = TextContent | ImageContent | ThinkingContent | ToolCall;

// `content` is what the context holds now: undefined for an omitted entry.
type Result = { entry: string; call: string; failed: boolean; content: Block[] | undefined };
type Response = { entry: string; content: Block[] | undefined; results: Result[] };

// `noted` tells that one of the removed results has a note.
type Removal = { targets: Target[]; tools: string[]; bytes: number; noted: boolean };

const KEEP: Removal = { targets: [], tools: [], bytes: 0, noted: false };

// Find what a distillation removes from `entries`.
//
// `removable` names the tools whose calls always go.  A failed `write` or `edit`,
// or one whose file is gone, goes too.  Every other call stays, because its
// result may be held nowhere else.
//
// `fileExists` receives the path as the model wrote it in a `write` or `edit`.
export function scanContext(
	removable: readonly string[],
	fileExists: (path: string) => boolean,
	entries: readonly SessionEntry[],
): Scan {
	function isRemovable(call: ToolCall, failed: boolean): boolean {
		if (removable.includes(call.name)) return true;
		if (call.name !== "write" && call.name !== "edit") return false;
		const path = call.arguments["path"];
		return failed || (typeof path === "string" && !fileExists(path));
	}

	const removals = groupResponses(entries).map((r) => distillResponse(isRemovable, r));
	const tools = removals.flatMap((r) => r.tools);
	const size = removals.reduce(
		({ bytes, noted }, r) => ({ bytes: bytes + r.bytes, noted: r.noted ? bytes + r.bytes : noted }),
		{ bytes: 0, noted: 0 },
	);
	return { targets: removals.flatMap((r) => r.targets), calls: tools.length, tools: [...new Set(tools)], ...size };
}

// Put each response together with its results, which follow it.
//
// The order of the entries tells which results are whose, because some
// providers use the same call ids again in a later response.
function groupResponses(entries: readonly SessionEntry[]): Response[] {
	const edits = new Map<string, ContextEditEntry["replacement"]>();
	for (const e of entries) if (e.type === "context_edit") edits.set(e.targetId, e.replacement);

	function currentContent(id: string, original: Block[]): Block[] | undefined {
		const edit = edits.get(id);
		if (edit === undefined) return original;
		if (edit === null) return undefined;
		return typeof edit.content === "string" ? [{ type: "text", text: edit.content }] : edit.content;
	}

	const responses: Response[] = [];
	for (const e of entries) {
		if (e.type !== "message") continue;
		const m = e.message;
		if (m.role === "assistant") {
			responses.push({ entry: e.id, content: currentContent(e.id, m.content), results: [] });
		} else if (m.role === "toolResult") {
			const content = currentContent(e.id, m.content);
			responses.at(-1)?.results.push({ entry: e.id, call: m.toolCallId, failed: m.isError, content });
		}
	}
	return responses;
}

function distillResponse(
	isRemovable: (call: ToolCall, failed: boolean) => boolean,
	{ entry, content, results }: Response,
): Removal {
	if (content === undefined) return KEEP;

	const calls = content.filter((b) => b.type === "toolCall");
	const pairs = calls.flatMap((call) => {
		const result = results.find((r) => r.call === call.id);
		return result ? [{ call, result }] : [];
	});
	// A call without a result: the response still runs, or was interrupted.
	if (calls.length === 0 || pairs.length < calls.length) return KEEP;

	const removable = pairs.filter(({ call, result }) => isRemovable(call, result.failed));
	if (removable.length === calls.length) {
		// A result that was blanked earlier goes too: its call does.
		const present = results.filter((r) => r.content !== undefined);
		return {
			targets: [entry, ...present.map((r) => r.entry)].map((id) => ({ entry: id, action: "omit" })),
			tools: calls.map((c) => c.name),
			bytes: sizeOf(content) + present.reduce((sum, r) => sum + sizeOf(r.content ?? []), 0),
			noted: present.some((r) => hasNote(r.content ?? [])),
		};
	}

	// The notice is not longer than itself, so nothing is blanked two times.
	const long = removable.filter(({ result }) => sizeOf(result.content ?? []) > NOTICE.length);
	return {
		targets: long.map(({ result }) => ({ entry: result.entry, action: "blank" })),
		tools: long.map(({ call }) => call.name),
		bytes: long.reduce((sum, { result }) => sum + sizeOf(result.content ?? []) - NOTICE.length, 0),
		noted: long.some(({ result }) => hasNote(result.content ?? [])),
	};
}

// Tell whether the last line of a result is a note.
function hasNote(content: readonly Block[]): boolean {
	const last = content.at(-1);
	return last?.type === "text" && (last.text.split("\n").at(-1) ?? "").startsWith(NOTE_START);
}

function sizeOf(content: readonly Block[]): number {
	return content.reduce((sum, b) => sum + blockSize(b), 0);
}

function blockSize(b: Block): number {
	switch (b.type) {
		case "text":
			return Buffer.byteLength(b.text);
		case "thinking":
			return Buffer.byteLength(b.thinking);
		case "toolCall":
			return Buffer.byteLength(b.name + JSON.stringify(b.arguments));
		case "image":
			// Its cost does not follow from the size of its data.
			return 0;
		default: {
			const never: never = b;
			throw new Error(`Unknown content block: ${JSON.stringify(never)}`);
		}
	}
}
