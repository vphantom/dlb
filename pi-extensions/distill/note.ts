// The note that tells the model how much a distillation would remove.
//
// Design (README.md, "Decisions" and "A task of many small steps"):
//
// - A model cannot tell how much output there is in its context: some distill
//   2KB, and others let 90KB accumulate.  The scan knows the size, so the model
//   gets it, and the guidelines forbid a distillation without a note.  The
//   model decides only what it alone knows: whether its current goal is reached.
// - The note is the last line of a result that a distillation removes.  Thus
//   no note is left after a distillation, and none must be removed.
// - It is added again only when the size has grown by NOTE_STEP: a line on
//   each result would read as an instruction to distill now.
//
// This file imports types only, so that `node --test` can run it without Pi.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { NOTE_START, type Scan } from "./scan.ts";

// The model gets its first note at this size.  It is more than MIN_BYTES of
// /distill: the user may ask for less than what the model does unasked.
export const NOTE_BYTES = 40 * 1024;

// The model gets its next note when this much was added since the latest one.
export const NOTE_STEP = 20 * 1024;

// Make the note for the context that `scan` is of, when it is time for one.
export function makeNote({ calls, bytes, noted }: Scan): string | undefined {
	if (bytes < NOTE_BYTES || bytes - noted < NOTE_STEP) return undefined;
	return (
		`${NOTE_START}${calls} tool calls with their output, ${Math.round(bytes / 1024)}KB, can leave the context. ` +
		"If your next call continues the same investigation or change, make it. " +
		"Call distill only before you start on something else, write, edit or answer.]"
	);
}

// Put `note` at the end of the content of a result.
//
// It goes into the last text block, because some providers get the blocks of
// a result as one text.
export function appendNote(content: readonly (TextContent | ImageContent)[], note: string): (TextContent | ImageContent)[] {
	const last = content.at(-1);
	return last?.type === "text"
		? [...content.slice(0, -1), { ...last, text: `${last.text}\n\n${note}` }]
		: [...content, { type: "text", text: note }];
}
