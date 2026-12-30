import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { findRequest, makeRequest, REQUEST_TYPE } from "./request.ts";

const base = { parentId: null, timestamp: "2026-01-01T00:00:00.000Z" };

function custom(id: string, customType: string): SessionEntry {
	return { ...base, type: "custom_message", id, customType, content: makeRequest("bash and ls"), display: true };
}

function user(id: string): SessionEntry {
	return { ...base, type: "message", id, message: { role: "user", content: "hello", timestamp: 0 } };
}

function result(id: string): SessionEntry {
	return {
		...base,
		type: "message",
		id,
		message: { role: "toolResult", toolCallId: "c", toolName: "bash", content: [], isError: false, timestamp: 0 },
	};
}

test("a request is found, also after other calls of the same run", () => {
	assert.equal(findRequest([user("u"), custom("r", REQUEST_TYPE)]), "r");
	assert.equal(findRequest([user("u"), custom("r", REQUEST_TYPE), result("t")]), "r");
});

test("without a request, there is none", () => {
	assert.equal(findRequest([]), undefined);
	assert.equal(findRequest([user("u"), result("t")]), undefined);
});

test("a request is void once another message follows it", () => {
	assert.equal(findRequest([custom("r", REQUEST_TYPE), user("u")]), undefined);
	assert.equal(findRequest([custom("r", REQUEST_TYPE), custom("d", "distill")]), undefined);
});
