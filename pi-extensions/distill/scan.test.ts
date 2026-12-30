import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { appendNote } from "./note.ts";
import { NOTE_START, NOTICE, type Scan, scanContext, type Target } from "./scan.ts";

const LONG = "output ".repeat(20);
const NOTHING: Scan = { targets: [], calls: 0, tools: [], bytes: 0, noted: 0 };
const NOTE = `${NOTE_START}3 tool calls]`;

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const base = (id: string) => ({ id, parentId: null, timestamp: "2026-12-26T00:00:00.000Z" });

const omit = (entry: string): Target => ({ entry, action: "omit" });
const blank = (entry: string): Target => ({ entry, action: "blank" });

function user(id: string, text = "question"): SessionEntry {
	return { ...base(id), type: "message", message: { role: "user", content: text, timestamp: 0 } };
}

function call(id: string, name: string, args: ToolCall["arguments"] = {}): ToolCall {
	return { type: "toolCall", id, name, arguments: args };
}

function response(id: string, ...content: AssistantMessage["content"]): SessionEntry {
	return {
		...base(id),
		type: "message",
		message: {
			role: "assistant",
			content,
			api: "anthropic-messages",
			provider: "openrouter",
			model: "test",
			usage: USAGE,
			stopReason: "toolUse",
			timestamp: 0,
		},
	};
}

function result(id: string, callId: string, text = LONG, isError = false): SessionEntry {
	return {
		...base(id),
		type: "message",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName: "unused",
			content: [{ type: "text", text }],
			isError,
			timestamp: 0,
		},
	};
}

function edit(target: Target): SessionEntry {
	const replacement = target.action === "omit" ? null : { content: NOTICE };
	return { ...base(`edit-${target.entry}`), type: "context_edit", targetId: target.entry, replacement };
}

const REMOVABLE = ["bash", "grep", "find", "ls"];

const scanWith = (fileExists: (path: string) => boolean, entries: SessionEntry[]) =>
	scanContext(REMOVABLE, fileExists, entries);

const scan = (...entries: SessionEntry[]) => scanWith(() => true, entries);

test("nothing to remove", () => {
	assert.deepEqual(scan(), NOTHING);
	assert.deepEqual(scan(user("u"), response("a", { type: "text", text: "answer" })), NOTHING);
});

for (const name of REMOVABLE) {
	test(`${name}: the response and its result are omitted`, () => {
		const s = scan(user("u"), response("a", call("1", name)), result("r", "1"));
		assert.deepEqual(s.targets, [omit("a"), omit("r")]);
		assert.deepEqual([s.calls, s.tools], [1, [name]]);
	});
}

for (const name of ["read", "distill", "commit"]) {
	test(`${name}: kept, also when it failed`, () => {
		assert.deepEqual(scan(response("a", call("1", name)), result("r", "1", LONG, true)), NOTHING);
	});
}

test("the list of removable tools decides", () => {
	const entries = [response("a", call("1", "search")), result("r", "1"), response("b", call("2", "bash")), result("s", "2")];
	assert.deepEqual(scanContext(["search"], () => true, entries).targets, [omit("a"), omit("r")]);
	assert.deepEqual(scanContext([], () => true, entries), NOTHING);
});

for (const name of ["write", "edit"]) {
	const entries = (failed: boolean) => [
		response("a", call("1", name, { path: "x.ts" })),
		result("r", "1", LONG, failed),
	];
	const removed = [omit("a"), omit("r")];

	test(`${name}: kept when its file exists`, () => {
		assert.deepEqual(scanWith((p) => p === "x.ts", entries(false)), NOTHING);
	});
	test(`${name}: omitted when its file is gone`, () => {
		assert.deepEqual(scanWith((p) => p !== "x.ts", entries(false)).targets, removed);
	});
	test(`${name}: omitted when it failed`, () => {
		assert.deepEqual(scan(...entries(true)).targets, removed);
	});
	test(`${name}: kept when its path is not a string`, () => {
		const s = scanWith(() => false, [response("a", call("1", name)), result("r", "1")]);
		assert.deepEqual(s, NOTHING);
	});
}

test("several removable calls: all results are omitted, each tool is named one time", () => {
	const s = scan(
		response("a", call("1", "bash"), call("2", "grep"), call("3", "bash")),
		result("r1", "1"),
		result("r2", "2"),
		result("r3", "3"),
	);
	assert.deepEqual(s.targets, [omit("a"), omit("r1"), omit("r2"), omit("r3")]);
	assert.deepEqual([s.calls, s.tools], [3, ["bash", "grep"]]);
});

test("mixed response: only the long results of removable calls are blanked", () => {
	const s = scan(
		response("a", call("1", "read"), call("2", "bash"), call("3", "bash")),
		result("r1", "1"),
		result("r2", "2"),
		result("r3", "3", "ok"),
	);
	assert.deepEqual(s, { targets: [blank("r2")], calls: 1, tools: ["bash"], bytes: LONG.length - NOTICE.length, noted: 0 });
});

// A response with one bash call, and its result.
function command(n: number, output = LONG): SessionEntry[] {
	return [response(`a${n}`, call(`${n}`, "bash")), result(`r${n}`, `${n}`, output)];
}

// The same, with a note at the end of the result, added as index.ts does.
function noted(n: number): SessionEntry[] {
	const content = appendNote([{ type: "text", text: LONG }], NOTE);
	return [...command(n), { ...base(`n${n}`), type: "context_edit", targetId: `r${n}`, replacement: { content } }];
}

test("the size at the latest note is the size up to its response", () => {
	const one = scan(...command(1)).bytes;
	const withNote = scan(...noted(1)).bytes;
	assert.equal(withNote, one + "\n\n".length + NOTE.length);

	assert.equal(scan(...command(1), ...command(2)).noted, 0);
	assert.equal(scan(...command(1), ...noted(2), ...command(3)).noted, one + withNote);
	assert.equal(scan(...noted(1), ...noted(2), ...command(3)).noted, 2 * withNote);
});

test("a note counts only as the last line of a result that is removed", () => {
	assert.equal(scan(...command(1, `${NOTE}\nmore output`)).noted, 0);
	assert.equal(scan(response("a", call("1", "read")), result("r", "1", NOTE)).noted, 0);

	const mixed = [response("a", call("1", "read"), call("2", "bash")), result("r1", "1"), result("r2", "2", `${LONG}\n\n${NOTE}`)];
	assert.ok(scan(...mixed).noted > 0);
	assert.equal(scan(...mixed, edit(blank("r2"))).noted, 0);
});

test("the size counts text, thinking, calls and results, in bytes", () => {
	const s = scan(
		response("a", { type: "thinking", thinking: "é" }, { type: "text", text: "abc" }, call("1", "ls", { path: "." })),
		result("r", "1", "12345"),
	);
	assert.equal(s.bytes, 2 + 3 + "ls".length + '{"path":"."}'.length + 5);
});

test("the running response is left alone: its distill call has no result", () => {
	const running = response("b", call("2", "bash"), call("3", "distill"));
	const s = scan(response("a", call("1", "bash")), result("r1", "1"), running, result("r2", "2"));
	assert.deepEqual(s.targets, [omit("a"), omit("r1")]);
});

test("a command beside an earlier distill call is blanked by the next distillation", () => {
	const s = scan(response("a", call("1", "bash"), call("2", "distill")), result("r1", "1"), result("r2", "2"));
	assert.deepEqual(s.targets, [blank("r1")]);
});

test("call ids that a provider uses again are matched in their own response", () => {
	const s = scan(
		response("a", call("1", "write", { path: "x" })),
		result("r1", "1", LONG, true),
		response("b", call("1", "write", { path: "x" })),
		result("r2", "1"),
	);
	assert.deepEqual(s.targets, [omit("a"), omit("r1")]);
});

test("a result blanked earlier is omitted when its whole response is", () => {
	const entries = [
		response("a", call("1", "bash"), call("2", "write", { path: "tmp.py" })),
		result("r1", "1"),
		result("r2", "2", "written"),
	];
	assert.deepEqual(scan(...entries).targets, [blank("r1")]);

	const later = scanWith(() => false, [...entries, edit(blank("r1"))]);
	assert.deepEqual(later.targets, [omit("a"), omit("r1"), omit("r2")]);
});

test("the latest edit of an entry counts", () => {
	const entries = [response("a", call("1", "read"), call("2", "bash")), result("r1", "1"), result("r2", "2")];
	const long: SessionEntry = { ...base("e"), type: "context_edit", targetId: "r2", replacement: { content: LONG } };
	assert.deepEqual(scan(...entries, long, edit(blank("r2"))), NOTHING);
	assert.deepEqual(scan(...entries, edit(blank("r2")), long).targets, [blank("r2")]);
});

// Branches of random responses, from a seed so that a failure can be repeated.
function randomBranch(seed: number): SessionEntry[] {
	let state = seed;
	const below = (n: number) => {
		state = (state * 48271) % 2147483647;
		return state % n;
	};
	const names = ["bash", "grep", "read", "write", "edit", "distill", "other"];
	return Array.from({ length: 12 }, (_, i) => {
		const calls = Array.from({ length: below(4) }, (_, j) =>
			call(`${i}.${j}`, names[below(names.length)] ?? "bash", { path: below(2) ? "kept" : "temporary" }),
		);
		const results = calls.map((c) => result(`r${c.id}`, c.id, below(2) ? LONG : "ok", below(4) === 0));
		return [user(`u${i}`), response(`a${i}`, ...calls), ...results];
	}).flat();
}

// The ids of the calls and of the results that the edits leave in the context.
function pairsLeft(entries: SessionEntry[]): { calls: string[]; results: string[] } {
	const omitted = new Set(entries.flatMap((e) => (e.type === "context_edit" && !e.replacement ? [e.targetId] : [])));
	const left = entries.flatMap((e) => (e.type === "message" && !omitted.has(e.id) ? [e.message] : []));
	return {
		calls: left.flatMap((m) =>
			m.role === "assistant" ? m.content.flatMap((b) => (b.type === "toolCall" ? [b.id] : [])) : [],
		),
		results: left.flatMap((m) => (m.role === "toolResult" ? [m.toolCallId] : [])),
	};
}

test("property: calls and results stay paired, and a second scan finds nothing", () => {
	for (let seed = 1; seed <= 500; seed++) {
		const branch = randomBranch(seed);
		// The first distillation sees the temporary file, the second does not.
		const once = [...branch, ...scanWith(() => true, branch).targets.map(edit)];
		const gone = (path: string) => path === "kept";
		const twice = [...once, ...scanWith(gone, once).targets.map(edit)];

		for (const entries of [once, twice]) {
			const { calls, results } = pairsLeft(entries);
			assert.deepEqual(calls, results, `seed ${seed}`);
		}
		assert.deepEqual(scanWith(() => true, once), NOTHING, `seed ${seed}`);
		assert.deepEqual(scanWith(gone, twice), NOTHING, `seed ${seed}`);
	}
});
