import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";

import { findBans, isEmpty, isFiltered, successor, usable } from "./bans.ts";

const HOUR = 60 * 60 * 1000;

function response(model: string, hours: number, fields: Partial<AssistantMessage>): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-completions",
		provider: "p",
		model,
		content: [{ type: "text", text: "Done." }],
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: hours * HOUR,
		...fields,
	};
}

const filter = (model: string) => response(model, 0, { stopReason: "error", rawStopReason: "content_filter" });
const success = (model: string) => response(model, 0, {});
const empty = (model: string, hours: number) => response(model, hours, { content: [] });
const aborted = (model: string) => response(model, 0, { stopReason: "aborted", content: [] });
const error = (model: string, hours: number, errorMessage = "temporary") =>
	response(model, hours, { stopReason: "error", content: [], errorMessage });
const errors = (model: string, count: number) => Array.from({ length: count }, () => error(model, 0));

function bansAt(hours: number, ...responses: readonly AssistantMessage[]) {
	return Object.fromEntries(findBans((r) => r.errorMessage === "temporary", hours * HOUR, responses));
}

// The successor in a seat with the models a and b, after the last of `responses`.
function successorAfter(...responses: readonly AssistantMessage[]): string | undefined {
	const models = ["a", "b"].map((id) => ({ provider: "p", id }));
	return successor(findBans(() => true, 1, responses), models, responses.at(-1) ?? success("a"))?.id;
}

test("a filter is found in the reason of the provider, whatever Pi made of it", () => {
	const filters = ["content_filter", "refusal", "sensitive", "content_filter.SAFETY", "stop.refusal"];
	const google = ["SAFETY", "PROHIBITED_CONTENT", "stop.SAFETY", "error.RECITATION", "stop.blocklist"];
	for (const rawStopReason of [...filters, ...google]) {
		assert.equal(isFiltered(response("a", 0, { rawStopReason })), true, rawStopReason);
	}
	const others = ["stop", "end_turn", "tool_calls.STOP", "stop.completed", "OTHER", "stop.MALFORMED_RESPONSE"];
	for (const rawStopReason of [...others, undefined]) {
		assert.equal(isFiltered(response("a", 0, { rawStopReason })), false, rawStopReason);
	}
});

test("a prompt that Google blocked is a filter, for the APIs of Google only", () => {
	const errorMessage = "Google prompt blocked: PROHIBITED_CONTENT";
	const blocked: Partial<AssistantMessage> = { stopReason: "error", content: [], errorMessage };
	assert.equal(isFiltered(response("a", 0, { ...blocked, api: "google-generative-ai" })), true);
	assert.equal(isFiltered(response("a", 0, { ...blocked, api: "google-vertex" })), true);
	assert.equal(isFiltered(response("a", 0, blocked)), false);
	assert.equal(isFiltered(response("a", 0, { ...blocked, api: "google-vertex", stopReason: "stop" })), false);
});

test("a success without text and without a tool call is empty, and not a filter", () => {
	const thinking = { type: "thinking", thinking: "Let me think" } as const;
	const call = { type: "toolCall", id: "1", name: "bash", arguments: {} } as const;
	const silent = response("a", 0, { content: [thinking, { type: "text", text: " \n" }] });
	assert.equal(isEmpty(empty("a", 0)), true);
	assert.equal(isEmpty(silent), true);
	assert.equal(isFiltered(silent), false);
	assert.equal(isEmpty(response("a", 0, { content: [thinking, call] })), false);
	assert.equal(isEmpty(success("a")), false);
	assert.equal(isEmpty(aborted("a")), false);
	assert.equal(isEmpty(error("a", 0)), false);
	assert.equal(isEmpty(response("a", 0, { content: [], rawStopReason: "stop.refusal" })), false);
});

test("a filter bans for ever, also after a success", () => {
	assert.deepEqual(bansAt(1000, filter("a"), success("a"), success("b")), { "p/a": { cause: "filter" } });
});

test("5 errors in a row ban until 12 hours after the first of the last 5", () => {
	const row = [1, 2, 3, 4, 5, 6].map((hours) => error("a", hours));
	assert.deepEqual(bansAt(6, ...row.slice(0, 4)), {});
	assert.deepEqual(bansAt(6, ...row), { "p/a": { cause: "failures", until: 14 * HOUR } });
	assert.deepEqual(bansAt(13.9, ...row), { "p/a": { cause: "failures", until: 14 * HOUR } });
	assert.deepEqual(bansAt(14, ...row), {});
});

test("3 empty responses in a row ban until 12 hours after the first of the last 3", () => {
	assert.deepEqual(bansAt(3, empty("a", 1), empty("a", 2)), {});
	assert.deepEqual(bansAt(4, empty("a", 1), empty("a", 2), empty("a", 3), empty("a", 4)), {
		"p/a": { cause: "failures", until: 14 * HOUR },
	});
	assert.deepEqual(bansAt(3, empty("a", 1), empty("a", 2), success("a"), empty("a", 3)), {});
});

test("errors and empty responses count apart, and neither ends the row of the other", () => {
	assert.deepEqual(bansAt(1, ...errors("a", 4), empty("a", 0), empty("a", 0)), {});
	assert.deepEqual(Object.keys(bansAt(1, empty("a", 0), error("a", 0), empty("a", 0), error("a", 0), empty("a", 0))), [
		"p/a",
	]);
	assert.deepEqual(Object.keys(bansAt(1, ...errors("a", 4), empty("a", 0), error("a", 0))), ["p/a"]);
});

test("with a ban for each cause, the later end counts", () => {
	const empties = [empty("a", 6), empty("a", 7), empty("a", 8)];
	const early = [1, 2, 3, 4, 5].map((hours) => error("a", hours));
	const late = [9, 10, 11, 12, 13].map((hours) => error("a", hours));
	assert.deepEqual(bansAt(8, ...early, ...empties), { "p/a": { cause: "failures", until: 18 * HOUR } });
	assert.deepEqual(bansAt(13, ...empties, ...late), { "p/a": { cause: "failures", until: 21 * HOUR } });
});

test("a success ends the row of errors of its model only, and an abort does not", () => {
	assert.deepEqual(bansAt(1, ...errors("a", 4), success("a"), error("a", 0)), {});
	assert.deepEqual(Object.keys(bansAt(1, ...errors("a", 4), success("b"), aborted("a"), error("a", 0))), ["p/a"]);
});

test("an error that is not temporary does not count", () => {
	assert.deepEqual(bansAt(1, ...errors("a", 4), error("a", 0, "not enough credits")), {});
});

test("a filter counts more than errors", () => {
	assert.deepEqual(bansAt(1, filter("a"), ...errors("a", 5)), { "p/a": { cause: "filter" } });
});

test("the models with a 12-hour ban come last, and those that a filter stopped do not come", () => {
	const bans = findBans(() => true, 1, [filter("a"), ...errors("b", 5)]);
	const models = ["a", "b", "c", "d"].map((id) => ({ provider: "p", id }));
	assert.deepEqual(
		usable(bans, models).map((m) => m.id),
		["c", "d", "b"],
	);
});

test("the successor is the next model, also the same one as long as it has no ban", () => {
	assert.equal(successorAfter(filter("a")), "b");
	assert.equal(successorAfter(empty("a", 0)), "a");
	assert.equal(successorAfter(empty("a", 0), empty("a", 0), empty("a", 0)), "b");
	assert.equal(successorAfter(filter("a"), empty("b", 0)), "b");
});

test("there is no successor when the same response would come again without an end", () => {
	const empties = (model: string) => [empty(model, 0), empty(model, 0), empty(model, 0)];
	// The last resort gave the same response again.
	assert.equal(successorAfter(filter("a"), ...empties("b")), undefined);
	assert.equal(successorAfter(...empties("b"), ...empties("a")), undefined);
	// The other model with a 12-hour ban comes first.
	assert.equal(successorAfter(...empties("a"), ...empties("b")), "a");
	assert.equal(successorAfter(filter("a"), filter("b")), undefined);
	// No ban can apply to a model that is not of the seat.
	assert.equal(successorAfter(filter("c")), undefined);
	assert.equal(successorAfter(empty("c", 0)), undefined);
});
