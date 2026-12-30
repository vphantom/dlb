// What the user sees of a distillation.
//
// Design: the tool has no renderers of its own.  Those
// of Pi show the start of the notes, all of them once expanded, and the result.
import type { MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { formatSize } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { MIN_BYTES } from "./request.ts";
import type { Scan } from "./scan.ts";

// The request of /distill: one line, and its text once expanded.
export function renderRequest(
	theme: Theme,
	{ expanded, keyHint, outputPad }: MessageRenderOptions,
	request: string,
): Text {
	const title = theme.fg("muted", "/distill: asked the model for its notes");
	const rest = expanded ? `\n\n${theme.fg("toolOutput", request)}` : ` (${keyHint("app.tools.expand", "to expand")})`;
	return new Text(title + rest, outputPad, 0);
}

// The result of the call.  The model sees it only when nothing is removed, or
// when the response holds another call.
export function report({ calls, tools, bytes }: Scan): string {
	if (calls === 0) return "Nothing to remove.";
	return `Removed ${countCalls(calls)} (${tools.join(", ")}) and output, ${formatSize(bytes)}.`;
}

// What /distill says when it leaves the context as it is.
export function tooSmall({ calls, bytes }: Scan): string {
	if (calls === 0) return "Nothing to distill";
	return `Not worth distilling yet: ${countCalls(calls)}, ${formatSize(bytes)}. The minimum is ${formatSize(MIN_BYTES)}`;
}

// The reminder in the footer: shown when /distill would do something.
export function reminder(theme: Theme, { bytes }: Scan): string | undefined {
	return bytes < MIN_BYTES ? undefined : theme.fg("dim", `distill:${formatSize(bytes)}`);
}

function countCalls(n: number): string {
	return `${n} tool ${n === 1 ? "call" : "calls"}`;
}
