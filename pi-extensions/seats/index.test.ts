// Runs the installed Pi with the extension, against the stub.  Each test has its own
// stub and its own configuration of Pi.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { type TestContext, test } from "node:test";

import { startStub, type Stub, type StubModel, writeConfig } from "./stub.ts";

type Env = { stub: Stub; dir: string };

type Seats = Readonly<Record<string, readonly StubModel[]>>;

type Run = { code: unknown; stdout: string; stderr: string };

const SEAT = ["--model", "seat/dev"];
const SAY = { type: "prompt", message: "Say done" };

async function setUp(t: TestContext, seats: Seats, defaultSeat?: string): Promise<Env> {
	const stub = await startStub();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seats-test-"));
	writeConfig(dir, stub.url, seats, defaultSeat);
	// No waiting before a retry, and a compaction also of a short session.
	const settings = {
		retry: { baseDelayMs: 1, maxRetries: 5 },
		compaction: { keepRecentTokens: 1 },
		defaultProvider: "openrouter",
		defaultModel: "claude-ok",
	};
	fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
	t.after(() => {
		stub.close();
		fs.rmSync(dir, { recursive: true });
	});
	return { stub, dir };
}

function spawnPi(dir: string, flags: readonly string[]) {
	const args = [
		...["--agent-dir", dir, "--session-dir", path.join(dir, "sessions"), "--offline"],
		...["-ne", "-ns", "-nc", "-np", "--no-mcp", "-e", import.meta.dirname, ...flags],
	];
	return spawn("pi", args, { cwd: dir, timeout: 30_000 });
}

// Runs one prompt in print mode.
async function print({ dir }: Env, ...flags: readonly string[]): Promise<Run> {
	const child = spawnPi(dir, [...flags, "-p", "Say done"]);
	// Pi reads its input to the end, and adds it to the prompt.
	child.stdin.end();
	const [stdout, stderr, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
	return { code, stdout, stderr };
}

// Sends RPC commands, each after the end of the previous one.  Gives the responses
// and the notifications.
async function rpc({ dir }: Env, flags: readonly string[], commands: readonly object[]): Promise<string> {
	const child = spawnPi(dir, ["--mode", "rpc", ...flags]);
	const closed = once(child, "close");
	const queue = [...commands];
	const next = () => {
		const command = queue.shift();
		if (command === undefined) {
			child.stdin.end();
		} else {
			child.stdin.write(`${JSON.stringify(command)}\n`);
		}
	};
	next();
	const lines: string[] = [];
	for await (const line of createInterface({ input: child.stdout })) {
		if (/^\{"type":"(response|extension_ui_request)"/.test(line)) {
			lines.push(line);
		}
		// A prompt that starts a run ends with `agent_settled`, everything else with the response.
		if (/^\{"type":"agent_settled"/.test(line) || (/^\{"type":"response"/.test(line) && !/"started"/.test(line))) {
			next();
		}
	}
	await closed;
	return lines.join("\n");
}

function modelsOf({ stub }: Env): readonly string[] {
	return stub.requests.map((r) => r.model);
}

function lastBody({ stub }: Env): string {
	return stub.requests.at(-1)?.body ?? "";
}

// The tools that a request declares, sorted.
function toolsOf(body: string): readonly (string | undefined)[] {
	return [...body.matchAll(/"type":"function","function":\{"name":"(\w+)"/g)].map((m) => m[1]).toSorted();
}

const WRITABLE = ["bash", "edit", "read", "write"];
const READ_ONLY = ["find", "grep", "ls", "read"];

// Replaces `seats.json`: each seat has the model `ok` and the fields given.
function writeSeats({ dir }: Env, fields: Readonly<Record<string, object>>, defaultSeat?: string): void {
	const seats = Object.fromEntries(
		Object.entries(fields).map(([key, rest]) => [key, { name: `AI ${key}`, models: ["ok"], ...rest }]),
	);
	const file = { default: defaultSeat, seats, models: { ok: { id: "openrouter/ok" } } };
	fs.writeFileSync(path.join(dir, "seats.json"), JSON.stringify(file));
}

// A writable seat `dev` and a read-only seat `judge`.
async function setUpJudge(t: TestContext, defaultSeat?: string): Promise<Env> {
	const env = await setUp(t, {});
	writeSeats(env, { dev: {}, judge: { readonly: true, description: "Reviews the work" } }, defaultSeat);
	return env;
}

function toolsOfRequests({ stub }: Env): readonly (readonly (string | undefined)[])[] {
	return stub.requests.map(({ body }) => toolsOf(body));
}

function command(message: string): object {
	return { type: "prompt", message };
}

// Writes an extension that shows the timeout of each `bash` call on stderr.  Gives its flags.
function timeoutProbe({ dir }: Env): readonly string[] {
	const file = path.join(dir, "probe.js");
	const handler = `(event) => console.error("timeout=" + event.input.timeout)`;
	fs.writeFileSync(file, `export default (pi) => { pi.on("tool_call", ${handler}); };\n`);
	return ["-e", file];
}

const FALLBACKS: readonly (readonly StubModel[])[] = [
	["filter-empty", "ok"],
	["filter-partial", "claude-ok"],
	["filter-native", "ok"],
	["filter-native-partial", "ok"],
	["filter-google", "ok"],
	["filter-in-tool", "ok"],
	["claude-refusal", "ok"],
	["claude-refusal-overloaded", "ok"],
	["filter-empty", "claude-refusal", "ok"],
];

for (const dev of FALLBACKS) {
	test(`one request to each of ${dev.join(", ")}`, async (t) => {
		const env = await setUp(t, { dev });
		const run = await print(env, ...SEAT);
		assert.deepEqual(modelsOf(env), dev);
		assert.equal(run.stdout, "Done.\n");
		assert.equal(run.code, 0);
	});
}

for (const model of ["cut-then-filter", "claude-cut-then-refusal"] as const) {
	test(`${model}: Pi retries the stream that was cut, then the filter bans the model`, async (t) => {
		const env = await setUp(t, { dev: [model, "ok"] });
		const run = await print(env, ...SEAT);
		assert.deepEqual(modelsOf(env), [model, model, "ok"]);
		assert.equal(run.stdout, "Done.\n");
	});
}

test("after 5 errors, the last retry of Pi goes to the next model", async (t) => {
	const env = await setUp(t, { dev: ["cut", "ok"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["cut", "cut", "cut", "cut", "cut", "ok"]);
	assert.equal(run.stdout, "Done.\n");
});

test("an empty response is tried again with the same model", async (t) => {
	const env = await setUp(t, { dev: ["empty-first", "ok"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["empty-first", "empty-first"]);
	assert.equal(run.stdout, "Done.\n");
});

test("after 3 empty responses, the next model continues", async (t) => {
	const env = await setUp(t, { dev: ["empty", "ok"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["empty", "empty", "empty", "ok"]);
	assert.equal(run.stdout, "Done.\n");
});

test("the run ends after 3 empty responses of the only model", async (t) => {
	const env = await setUp(t, { dev: ["empty"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["empty", "empty", "empty"]);
	assert.match(run.stderr, /The response of empty is empty\. No model is left/);
	assert.equal(run.stdout, "");
	assert.equal(run.code, 0);
});

for (const dev of [
	["filter-empty", "ok"],
	["cut", "ok"],
] as const) {
	test(`${dev.join(", ")}: the system prompt of each request names its model, and not the seat`, async (t) => {
		const env = await setUp(t, { dev });
		await print(env, ...SEAT);
		for (const { model, body } of env.stub.requests) {
			const names = body.match(/You are powered by the model [^\\]*/g);
			assert.deepEqual(names, [`You are powered by the model ${model} (provider: openrouter).`]);
		}
	});
}

test("the status line names the seat and the model of the next request", async (t) => {
	const env = await setUp(t, { dev: ["cut", "ok"] });
	const output = await rpc(env, SEAT, [SAY, { type: "set_model", provider: "openrouter", modelId: "claude-ok" }]);
	const statuses = output.split("\n").flatMap((line) => {
		const status = /"method":"setStatus","statusKey":"seats"(?:,"statusText":"([^"]*)")?/.exec(line);
		return status ? [status[1] ?? ""] : [];
	});
	assert.deepEqual([...new Set(statuses)], ["dev(cut)", "dev(ok)", ""]);
});

test("when errors ban each model, the first one that no filter stopped is tried again", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "cut"] });
	await print(env, ...SEAT);
	await print(env, "--continue");
	assert.deepEqual([...new Set(modelsOf(env).slice(1))], ["cut"]);
	assert.equal(modelsOf(env).length, 1 + 6 + 6);
});

test("the next request does not hold the partial text of an error", async (t) => {
	const env = await setUp(t, { dev: ["filter-partial", "ok"] });
	await print(env, ...SEAT);
	assert.doesNotMatch(lastBody(env), /The first half/);
	assert.match(lastBody(env), /The previous response was lost/);
});

test("the next model gets the tool calls that were complete before the filter", async (t) => {
	const env = await setUp(t, { dev: ["filter-after-tool", "ok"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["filter-after-tool", "filter-after-tool", "ok"]);
	assert.match(lastBody(env), /"role":"tool","content":"tool-output/);
	assert.equal(run.stdout, "Done.\n");
});

test("a tool call that a filter stopped does not run", async (t) => {
	const env = await setUp(t, { dev: ["filter-in-tool", "ok"] });
	await print(env, ...SEAT);
	assert.doesNotMatch(lastBody(env), /never-run/);
});

test("the run ends with the error when no model is left", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "filter-partial"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["filter-empty", "filter-partial"]);
	assert.match(run.stderr, /No model is left.*content_filter/s);
	assert.equal(run.code, 1);
});

test("the run ends without an error when Pi takes the last filter for a success", async (t) => {
	const env = await setUp(t, { dev: ["filter-native"] });
	const run = await print(env, ...SEAT);
	assert.deepEqual(modelsOf(env), ["filter-native"]);
	assert.match(run.stderr, /A content filter stopped filter-native\. No model is left/);
	assert.equal(run.code, 0);
});

test("a ban holds when the session is resumed", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "ok"] });
	await print(env, ...SEAT);
	await print(env, "--continue");
	assert.deepEqual(modelsOf(env), ["filter-empty", "ok", "ok"]);
});

test("a ban holds in another seat", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "ok"], judge: ["filter-empty", "claude-ok"] });
	const output = await rpc(env, SEAT, [
		SAY,
		{ type: "prompt", message: "/seat judge" },
		{ type: "prompt", message: "/seat" },
		SAY,
	]);
	assert.deepEqual(modelsOf(env), ["filter-empty", "ok", "claude-ok"]);
	assert.match(output, /> judge: AI judge: filter-empty \(banned: content filter\), claude-ok/);
});

test("an unknown seat changes nothing", async (t) => {
	const env = await setUp(t, { dev: ["ok"] });
	const output = await rpc(env, [], [{ type: "prompt", message: "/seat nobody" }, SAY]);
	assert.match(output, /Unknown seat \\"nobody\\"/);
	assert.deepEqual(modelsOf(env), ["claude-ok"]);
});

test("without a seat, there is no fallback, but the ban counts later", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "ok"] });
	await rpc(env, ["--model", "openrouter/filter-empty"], [SAY, { type: "prompt", message: "/seat dev" }, SAY]);
	assert.deepEqual(modelsOf(env), ["filter-empty", "ok"]);
});

test("the default seat applies when Pi starts, and after /new", async (t) => {
	const env = await setUp(t, { dev: ["ok"] }, "dev");
	await rpc(env, [], [SAY, { type: "new_session" }, SAY]);
	assert.deepEqual(modelsOf(env), ["ok", "ok"]);
});

test("--model has priority over the default seat, until /new", async (t) => {
	const env = await setUp(t, { dev: ["ok"] }, "dev");
	await rpc(env, ["--model", "openrouter/claude-ok"], [SAY, { type: "new_session" }, SAY]);
	assert.deepEqual(modelsOf(env), ["claude-ok", "ok"]);
});

test("the default seat does not change an existing session", async (t) => {
	const env = await setUp(t, {});
	await print(env);
	writeConfig(env.dir, env.stub.url, { dev: ["ok"] }, "dev");
	await print(env, "--continue");
	assert.deepEqual(modelsOf(env), ["claude-ok", "claude-ok"]);
});

test("a session whose seat no longer exists continues without one, and keeps its bans", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "ok"] });
	await print(env, ...SEAT);
	writeConfig(env.dir, env.stub.url, { judge: ["filter-empty", "claude-ok"] }, "judge");
	const run = await print(env, "--continue");
	assert.match(run.stderr, /The seat "dev" no longer exists/);
	await rpc(env, ["--continue"], [{ type: "prompt", message: "/seat judge" }, SAY]);
	assert.deepEqual(modelsOf(env), ["filter-empty", "ok", "ok", "claude-ok"]);
});

test("a project replaces a seat and adds one, which a resumed session keeps", async (t) => {
	const env = await setUp(t, { dev: ["claude-ok"] });
	const seats = { dev: { name: "Dev", models: ["ok"] }, local: { name: "Local", models: ["ok"] } };
	fs.mkdirSync(path.join(env.dir, ".pi"));
	fs.writeFileSync(path.join(env.dir, ".pi", "seats.json"), JSON.stringify({ seats }));
	await rpc(env, ["--approve", ...SEAT], [SAY, { type: "prompt", message: "/seat local" }, SAY]);
	await rpc(env, ["--approve", "--continue"], [SAY]);
	assert.deepEqual(modelsOf(env), ["ok", "ok", "ok"]);
});

test("a project that is not trusted changes nothing", async (t) => {
	const env = await setUp(t, { dev: ["claude-ok"] });
	fs.mkdirSync(path.join(env.dir, ".pi"));
	const seats = { dev: { name: "Dev", models: ["ok"] } };
	fs.writeFileSync(path.join(env.dir, ".pi", "seats.json"), JSON.stringify({ seats }));
	await print(env, "--no-approve", ...SEAT);
	assert.deepEqual(modelsOf(env), ["claude-ok"]);
});

test("the thinking level of the session comes back after a seat", async (t) => {
	const env = await setUp(t, { dev: ["ok"] });
	const output = await rpc(
		env,
		["--model", "openrouter/claude-ok:high"],
		[
			{ type: "prompt", message: "/seat dev" },
			{ type: "set_model", provider: "openrouter", modelId: "claude-ok" },
			{ type: "get_state" },
		],
	);
	assert.match(output, /"command":"get_state".*"thinkingLevel":"high"/);
});

test("a compaction uses a model that is not banned", async (t) => {
	const env = await setUp(t, { dev: ["filter-empty", "ok"] });
	assert.match(await rpc(env, SEAT, [SAY, { type: "compact" }]), /"command":"compact","success":true/);
	assert.deepEqual([...new Set(modelsOf(env).slice(1))], ["ok"]);
});

for (const model of ["filter-second", "empty-second", "claude-refusal-overloaded-second"] as const) {
	test(`${model}: the next model makes the summary, without a retry`, async (t) => {
		const env = await setUp(t, { dev: [model, "ok"] });
		const output = await rpc(env, SEAT, [SAY, { type: "compact" }]);
		assert.match(output, /"command":"compact","success":true.*"summary":".*Done\./);
		assert.deepEqual(modelsOf(env), [model, model, "ok"]);
	});
}

test("a compaction retries a temporary error with the same model", async (t) => {
	const env = await setUp(t, { dev: ["cut-second", "ok"] });
	const output = await rpc(env, SEAT, [SAY, { type: "compact" }]);
	assert.match(output, /"command":"compact","success":true.*"summary":".*Done\./);
	assert.deepEqual(modelsOf(env), ["cut-second", "cut-second", "cut-second"]);
});

test("the tool calls of a response run one at a time, in order", async (t) => {
	const env = await setUp(t, { dev: ["two-tools"] });
	const run = await print(env, ...SEAT);
	assert.equal(fs.readFileSync(path.join(env.dir, "order"), "utf8"), "first\nsecond\n");
	assert.equal(run.stdout, "Done.\n");
});

test("bash has a default timeout, which the model knows and can replace", async (t) => {
	const env = await setUp(t, {});
	const run = await print(env, ...timeoutProbe(env), "--model", "openrouter/two-tools");
	assert.deepEqual(run.stderr.match(/timeout=\w+/g), ["timeout=300", "timeout=7"]);
	assert.match(lastBody(env), /default 300/);
	assert.doesNotMatch(lastBody(env), /no default timeout/);
});

test("bash keeps the shell and the command prefix of Pi's settings", async (t) => {
	const env = await setUp(t, { dev: ["two-tools"] });
	const shellPath = path.join(env.dir, "shell");
	fs.writeFileSync(shellPath, '#!/bin/sh\necho from-shell\nexec bash "$@"\n', { mode: 0o755 });
	fs.writeFileSync(
		path.join(env.dir, "settings.json"),
		JSON.stringify({ shellPath, shellCommandPrefix: "echo from-prefix" }),
	);
	await print(env, ...SEAT);
	assert.match(lastBody(env), /from-shell\\nfrom-prefix/);
});

test("a tool that was disabled during the session stays so when it is resumed", async (t) => {
	const env = await setUp(t, { dev: ["ok"] });
	const file = path.join(env.dir, "disable.js");
	const handler = `() => pi.setActiveTools(["read"])`;
	fs.writeFileSync(file, `export default (pi) => { pi.on("session_start", ${handler}); };\n`);
	await print(env, ...SEAT, "-e", file);
	await print(env, "--continue");
	assert.deepEqual(env.stub.requests.map(({ body }) => toolsOf(body)), [["read"], ["read"]]);
});

for (const [flags, names] of [
	[[], ["bash", "edit", "read", "write"]],
	[["--tools", "read"], ["read"]],
] as const) {
	test(`the extension activates no tool: ${flags.join(" ") || "no flags"}`, async (t) => {
		const env = await setUp(t, { dev: ["ok"] });
		await print(env, ...SEAT, ...flags);
		assert.deepEqual(toolsOf(lastBody(env)), names);
	});
}

test("a session that starts with a read-only seat is read-only, also when it is resumed", async (t) => {
	const env = await setUpJudge(t);
	await print(env, "--model", "seat/judge");
	assert.match(lastBody(env), /read_only_mode/);
	await print(env, "--continue");
	assert.match(lastBody(env), /read_only_mode/);
	assert.deepEqual(toolsOfRequests(env), [READ_ONLY, READ_ONLY]);
});

test("the default seat sets the mode, also after /new", async (t) => {
	const env = await setUpJudge(t, "judge");
	await rpc(env, [], [SAY, command("/readonly off"), SAY, { type: "new_session" }, SAY]);
	assert.deepEqual(toolsOfRequests(env), [READ_ONLY, WRITABLE, READ_ONLY]);
});

test("the selection of a seat sets the mode, and an ordinary model keeps it", async (t) => {
	const env = await setUpJudge(t);
	const output = await rpc(env, SEAT, [
		SAY,
		command("/seat judge"),
		command("/seat"),
		SAY,
		command("/seat dev"),
		SAY,
		{ type: "set_model", provider: "seat", modelId: "judge" },
		SAY,
		{ type: "set_model", provider: "openrouter", modelId: "ok" },
		SAY,
	]);
	assert.deepEqual(toolsOfRequests(env), [WRITABLE, READ_ONLY, WRITABLE, READ_ONLY, READ_ONLY]);
	assert.match(output, /> judge: AI judge \(read-only\): ok/);
});

test("/readonly changes the mode of a seat, and a resumed session keeps the change", async (t) => {
	const env = await setUpJudge(t);
	await rpc(env, ["--model", "seat/judge"], [command("/readonly off"), SAY]);
	await print(env, "--continue");
	assert.deepEqual(toolsOfRequests(env), [WRITABLE, WRITABLE]);
});

test("/readonly changes the mode of a seat of a project, and a resumed session keeps the change", async (t) => {
	const env = await setUp(t, {});
	const seats = { local: { name: "Local", models: ["ok"], readonly: true } };
	fs.mkdirSync(path.join(env.dir, ".pi"));
	fs.writeFileSync(path.join(env.dir, ".pi", "seats.json"), JSON.stringify({ seats }));
	await rpc(env, ["--approve"], [command("/seat local"), SAY, command("/readonly off"), SAY]);
	await rpc(env, ["--approve", "--continue"], [SAY]);
	assert.deepEqual(modelsOf(env), ["ok", "ok", "ok"]);
	assert.deepEqual(toolsOfRequests(env), [READ_ONLY, WRITABLE, WRITABLE]);
});

test("/readonly works without a seat, and /ro is its alias", async (t) => {
	const env = await setUp(t, {});
	await rpc(env, ["--model", "openrouter/ok"], [command("/readonly"), SAY, command("/ro"), SAY]);
	assert.deepEqual(toolsOfRequests(env), [READ_ONLY, WRITABLE]);
});

test("a seat with a field that is not valid is ignored, with a warning", async (t) => {
	const env = await setUp(t, {});
	writeSeats(env, { dev: {}, judge: { readonly: "yes" }, clerk: { description: 1 } });
	const run = await print(env, ...SEAT);
	assert.match(run.stderr, /seats\.judge: readonly is not true or false/);
	assert.match(run.stderr, /seats\.clerk: the description is not a string/);
	assert.equal(run.stdout, "Done.\n");
});

test("the compaction is cancelled when no model can make the summary", async (t) => {
	const env = await setUp(t, { dev: ["empty-second"] });
	const output = await rpc(env, SEAT, [SAY, { type: "compact" }]);
	assert.match(output, /No model of the seat/);
	assert.match(output, /"command":"compact","success":false/);
});
