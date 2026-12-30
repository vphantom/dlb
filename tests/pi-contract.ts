// Runs the installed Pi against the proxy of spi, to detect a new version of Pi
// that no longer agrees with what spi copied from it: the allowlists of the
// proxy, and the name of the session directory (`encode`).  Run by spi-test.sh.
//
// Usage: node pi-contract.ts <proxy port> <socket of the stub> <PNG file>
//            <MODELS_ALLOW> <MODELS_DENY>
// The last two are the lists of spi, each joined with spaces.
// Pi gets the environment and the working directory of this process.
// Writes the session directory that Pi chose to stdout, and each disagreement
// to stderr.
//
// Design:
// - Only the documented RPC mode of Pi, not its modules, which can move.
// - The models come from Pi, because their names change with each version.  Pi
//   makes the same kind of request for all models with the same settings, so one
//   model of each kind that the lists accept has a conversation.  The names of
//   all are checked: the proxy must refuse those that the lists refuse.
// - A stub answers in place of OpenRouter.  It asks for a tool call first, so
//   that the next request holds thinking, a tool call and its result.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";

type Model = { id: string; path: string; kind: string; images: boolean };

type Pi = {
	child: ChildProcessWithoutNullStreams;
	// Sends a command, and gives the `data` of its response.
	send: (command: Record<string, unknown>) => Promise<unknown>;
	// Sends a prompt, and waits until Pi has nothing more to do.
	prompt: (image: string | undefined) => Promise<void>;
};

const PATHS: ReadonlyMap<unknown, string> = new Map([
	["anthropic-messages", "/api/v1/v1/messages"],
	["openai-completions", "/api/v1/chat/completions"],
]);

// The change of level during a conversation matters: some models get it in a
// message.
const THINKING_LEVELS = ["high", "low", "off"] as const;

// The value at `keys` in a JSON value, or undefined.
function at(value: unknown, ...keys: readonly string[]): unknown {
	let v = value;
	for (const key of keys) {
		if (typeof v !== "object" || v === null) {
			return undefined;
		}
		v = Object.entries(v).find(([k]) => k === key)?.[1];
	}
	return v;
}

function list(value: unknown): readonly unknown[] {
	if (!Array.isArray(value)) {
		throw new Error(`Not an array: ${JSON.stringify(value)}`);
	}
	return value;
}

function text(value: unknown): string {
	if (typeof value !== "string") {
		throw new Error(`Not a string: ${JSON.stringify(value)}`);
	}
	return value;
}

function toModel(value: unknown): Model {
	const api = at(value, "api");
	const path = PATHS.get(api);
	if (path === undefined) {
		throw new Error(`Pi has a new API for OpenRouter: ${JSON.stringify(api)}`);
	}
	const input = list(at(value, "input"));
	return {
		id: text(at(value, "id")),
		path,
		kind: JSON.stringify([api, at(value, "reasoning"), input, at(value, "compat")]),
		images: input.includes("image"),
	};
}

// The events of a streamed answer: thinking, then a call of the tool `read` for
// the file `toolPath`, or a text when it is undefined.

function chatEvents(toolPath: string | undefined): readonly unknown[] {
	const reasoning = {
		reasoning: "r",
		reasoning_details: [{ type: "reasoning.encrypted", data: "d", id: "r1", index: 0 }],
	};
	const args = JSON.stringify({ path: toolPath });
	const call = { index: 0, id: "call_1", type: "function", function: { name: "read", arguments: args } };
	const answer = toolPath === undefined ? { content: "done" } : { tool_calls: [call] };
	const reason = toolPath === undefined ? "stop" : "tool_calls";
	return [
		{ id: "1", choices: [{ index: 0, delta: { role: "assistant", ...reasoning } }] },
		{ id: "1", choices: [{ index: 0, delta: answer }] },
		{
			id: "1",
			choices: [{ index: 0, delta: {}, finish_reason: reason }],
			usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
		},
	];
}

function messagesEvents(model: unknown, toolPath: string | undefined): readonly unknown[] {
	const usage = { input_tokens: 1, output_tokens: 1 };
	const partial_json = JSON.stringify({ path: toolPath });
	const [block, delta, stop_reason] =
		toolPath === undefined
			? [{ type: "text", text: "" }, { type: "text_delta", text: "done" }, "end_turn"]
			: [
					{ type: "tool_use", id: "toolu_1", name: "read", input: {} },
					{ type: "input_json_delta", partial_json },
					"tool_use",
				];
	return [
		{
			type: "message_start",
			message: { id: "1", type: "message", role: "assistant", model, content: [], usage },
		},
		{
			type: "content_block_start",
			index: 0,
			content_block: { type: "thinking", thinking: "t", signature: "s" },
		},
		{ type: "content_block_stop", index: 0 },
		{
			type: "content_block_start",
			index: 1,
			content_block: { type: "redacted_thinking", data: "d" },
		},
		{ type: "content_block_stop", index: 1 },
		{ type: "content_block_start", index: 2, content_block: block },
		{ type: "content_block_delta", index: 2, delta },
		{ type: "content_block_stop", index: 2 },
		{ type: "message_delta", delta: { stop_reason }, usage },
		{ type: "message_stop" },
	];
}

const [port, stubSocket, png, allow, deny] = process.argv.slice(2).map(text);
if (
	port === undefined ||
	stubSocket === undefined ||
	png === undefined ||
	allow === undefined ||
	deny === undefined
) {
	throw new Error("Missing argument: see the usage above");
}
// Without the empty entry that an empty list gives.
const allowed = allow.split(" ").filter((entry) => entry !== "");
const denied = deny.split(" ").filter((entry) => entry !== "");

// Tells whether the lists of spi accept `model`.
function isAccepted(model: Model): boolean {
	const id = model.id.toLowerCase();
	return allowed.some((entry) => id.includes(entry)) && !denied.some((entry) => id.includes(entry));
}

// The disagreements, each with the first model that shows it.
const problems = new Map<string, string>();
let current = "(start)";

function report(problem: string): void {
	if (!problems.has(problem)) {
		problems.set(problem, current);
	}
}

// The bodies that reached the stub since the last prompt.
let bodies: string[] = [];
// The file that the next answer asks to read.
let nextToolPath: string | undefined;

const stub = http.createServer(async (req, res) => {
	let raw = "";
	for await (const chunk of req) {
		raw += String(chunk);
	}
	bodies.push(raw);
	const toolPath = nextToolPath;
	nextToolPath = undefined;
	const model = at(JSON.parse(raw), "model");
	const events = req.url?.startsWith("/api/v1/messages")
		? messagesEvents(model, toolPath)
		: chatEvents(toolPath);
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const event of events) {
		const type = at(event, "type");
		res.write(`${type === undefined ? "" : `event: ${text(type)}\n`}data: ${JSON.stringify(event)}\n\n`);
	}
	res.end("data: [DONE]\n\n");
});

function startPi(): Pi {
	const child = spawn("pi", ["--mode", "rpc", "--approve"], { stdio: "pipe" });
	const waiting = new Map<string, (response: unknown) => void>();
	let settled = (): void => {};
	let count = 0;
	let rest = "";

	function receive(line: string): void {
		const record: unknown = JSON.parse(line);
		switch (at(record, "type")) {
			case "response":
				waiting.get(text(at(record, "id")))?.(record);
				return;
			case "message_end":
				if (at(record, "message", "stopReason") === "error") {
					report(String(at(record, "message", "errorMessage")));
				}
				return;
			case "agent_settled":
				settled();
				return;
			default:
				return;
		}
	}

	child.stderr.pipe(process.stderr);
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		const lines = (rest + chunk).split("\n");
		rest = lines.pop() ?? "";
		lines.forEach(receive);
	});
	child.on("exit", (code) => {
		if (!child.stdin.writableEnded) {
			throw new Error(`Pi stopped (exit ${code}), last model: ${current}`);
		}
	});

	async function send(command: Record<string, unknown>): Promise<unknown> {
		const id = String(count++);
		const response = await new Promise<unknown>((resolve) => {
			waiting.set(id, resolve);
			child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
		});
		waiting.delete(id);
		if (at(response, "success") !== true) {
			report(`${text(command["type"])}: ${String(at(response, "error"))}`);
		}
		return at(response, "data");
	}

	async function prompt(image: string | undefined): Promise<void> {
		const done = new Promise<void>((resolve) => {
			settled = resolve;
		});
		const images = image === undefined ? [] : [{ type: "image", data: image, mimeType: "image/png" }];
		await send({ type: "prompt", message: "m", images });
		await done;
	}

	return { child, send, prompt };
}

// The proxy must accept the name of `model`, or refuse it, as the lists do.
async function checkName(model: Model): Promise<void> {
	const body = JSON.stringify({ model: model.id, messages: [] });
	const response = await fetch(`http://127.0.0.1:${port}${model.path}`, { method: "POST", body });
	const answer = await response.text();
	const expected = isAccepted(model) ? 200 : 403;
	if (response.status !== expected) {
		report(`status ${response.status}, not ${expected}: ${answer.slice(0, 200)}`);
	}
}

async function converse(pi: Pi, model: Model, file: string): Promise<void> {
	await pi.send({ type: "new_session" });
	await pi.send({ type: "set_model", provider: "openrouter", modelId: model.id });
	for (const level of THINKING_LEVELS) {
		await pi.send({ type: "set_thinking_level", level });
		bodies = [];
		nextToolPath = file;
		await pi.prompt(model.images ? fs.readFileSync(file, "base64") : undefined);
		// The checks below keep this test from passing when Pi sends less than
		// it should, for example after a new name of the tool `read`.
		if (bodies.length !== 2) {
			report(`${bodies.length} requests reached the stub for a prompt with a tool call, not 2`);
		} else if (level === THINKING_LEVELS[0] && model.images) {
			const found = bodies[1]?.match(/"type":"image(_url)?"/g)?.length ?? 0;
			if (found !== 2) {
				report(`${found} images in the request after the tool call, not 2`);
			}
		}
	}
	// Has its own request, without tools.
	bodies = [];
	// Remains when the proxy refused the last prompt.
	nextToolPath = undefined;
	await pi.send({ type: "compact" });
	if (bodies.length === 0) {
		report("no request for a compaction reached the stub");
	}
}

await once(stub.listen(stubSocket), "listening");
const pi = startPi();
// Both would add requests to those that `converse` counts.
await pi.send({ type: "set_auto_retry", enabled: false });
await pi.send({ type: "set_auto_compaction", enabled: false });

const sessionFile = text(at(await pi.send({ type: "get_state" }), "sessionFile"));
process.stdout.write(`${sessionFile.slice(0, sessionFile.lastIndexOf("/"))}\n`);

const models = list(at(await pi.send({ type: "get_available_models" }), "models")).map(toModel);
const accepted = models.filter(isAccepted);
if (accepted.length === 0) {
	throw new Error("Pi has no model for OpenRouter that the lists of spi accept");
}
for (const model of models) {
	current = model.id;
	await checkName(model);
}
const kinds = new Map(accepted.map((m) => [m.kind, m]));
for (const model of kinds.values()) {
	current = model.id;
	await converse(pi, model, png);
}

pi.child.stdin.end();
await once(pi.child, "exit");
for (const [problem, model] of problems) {
	process.stderr.write(`${model}: ${problem}\n`);
}
process.exit(problems.size === 0 ? 0 : 1);
