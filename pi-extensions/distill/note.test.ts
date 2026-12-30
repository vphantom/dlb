import assert from "node:assert/strict";
import { test } from "node:test";
import { appendNote, makeNote, NOTE_BYTES, NOTE_STEP } from "./note.ts";
import { NOTE_START, type Scan } from "./scan.ts";

const scan = (bytes: number, noted = 0): Scan => ({ targets: [], calls: 14, tools: ["bash"], bytes, noted });

test("no note below the first size", () => {
	assert.equal(makeNote(scan(NOTE_BYTES - 1)), undefined);
});

test("the first note has the number of calls and the size", () => {
	const note = makeNote(scan(NOTE_BYTES + 600)) ?? "";
	assert.ok(note.startsWith(`${NOTE_START}14 tool calls with their output, 41KB, can leave the context.`));
	assert.ok(note.endsWith("]") && !note.includes("\n"));
});

test("the next note comes when the step was added since the latest one", () => {
	assert.equal(makeNote(scan(NOTE_BYTES + NOTE_STEP - 1, NOTE_BYTES)), undefined);
	assert.notEqual(makeNote(scan(NOTE_BYTES + NOTE_STEP, NOTE_BYTES)), undefined);
});

test("a note from before the first size delays the next one", () => {
	assert.equal(makeNote(scan(NOTE_BYTES, NOTE_BYTES - 1)), undefined);
});

test("the note goes into the last text block", () => {
	const image = { type: "image", data: "", mimeType: "image/png" } as const;
	assert.deepEqual(appendNote([image, { type: "text", text: "out" }], "[note]"), [image, { type: "text", text: "out\n\n[note]" }]);
});

test("a result without text at its end gets a block for the note", () => {
	const image = { type: "image", data: "", mimeType: "image/png" } as const;
	assert.deepEqual(appendNote([], "[note]"), [{ type: "text", text: "[note]" }]);
	assert.deepEqual(appendNote([image], "[note]"), [image, { type: "text", text: "[note]" }]);
});
