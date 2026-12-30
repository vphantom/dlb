import assert from "node:assert/strict";
import { test } from "node:test";
import { deliver, MESSAGE_TYPE } from "./deliver.ts";
import { NOTICE } from "./scan.ts";

test("each target gets its edit, then the response goes, then the notes come", () => {
	const entries = deliver(
		undefined,
		["response", "result"],
		[
			{ entry: "a", action: "omit" },
			{ entry: "b", action: "blank" },
		],
		3,
		["bash", "grep"],
		"foo.ts: line 4 changed",
	);
	assert.deepEqual(entries.slice(0, -1), [
		{ type: "context_edit", targetId: "a", replacement: null },
		{ type: "context_edit", targetId: "b", replacement: { content: NOTICE } },
		{ type: "context_edit", targetId: "response", replacement: null },
		{ type: "context_edit", targetId: "result", replacement: null },
	]);

	const message = entries.at(-1);
	assert.ok(message?.type === "custom_message" && typeof message.content === "string");
	assert.equal(message.customType, MESSAGE_TYPE);
	assert.match(message.content, /^This message is from the harness, not from the user\./);
	assert.match(message.content, /removed 3 earlier tool calls of yours \(bash, grep\) .* and the distill call itself/);
	assert.match(message.content, /<notes>\nfoo\.ts: line 4 changed\n<\/notes>/);
	assert.match(message.content, /do not do it again.*Go on with/);
});

test("one call is one call", () => {
	const message = deliver(undefined, [], [{ entry: "a", action: "omit" }], 1, ["bash"], "notes").at(-1);
	assert.ok(message?.type === "custom_message" && typeof message.content === "string");
	assert.match(message.content, /removed 1 earlier tool call of yours \(bash\) /);
});

test("the request of the user goes too, and the model is told to wait", () => {
	const entries = deliver("request", ["response"], [{ entry: "a", action: "omit" }], 1, ["bash"], "notes");
	assert.deepEqual(
		entries.map((e) => (e.type === "context_edit" ? e.targetId : e.type)),
		["a", "request", "response", "custom_message"],
	);
	const message = entries.at(-1);
	assert.ok(message?.type === "custom_message" && typeof message.content === "string");
	assert.match(message.content, /asked for it with \/distill/);
	assert.doesNotMatch(message.content, /Go on with/);
});

test("a response that must stay is not edited", () => {
	const entries = deliver(undefined, [], [{ entry: "a", action: "omit" }], 1, ["bash"], "notes");
	assert.deepEqual(
		entries.map((e) => (e.type === "context_edit" ? e.targetId : e.type)),
		["a", "custom_message"],
	);
});
