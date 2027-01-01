// A stand-in for OpenRouter whose models are stopped by a content filter, because
// a real filter cannot be triggered on demand.  For the tests, and to see in the
// terminal what Pi shows: `node pi-extensions/seats/stub.ts` prints how.
//
// Design:
// - The name of a model is its behavior: a test chooses the behavior with the model
//   that it selects.
// - Pi gets the models as additions to its own provider `openrouter`, because it
//   reads `native_finish_reason` only from that provider.
// - Both APIs, because Pi uses `anthropic-messages` for the Claude models of
//   OpenRouter, and `openai-completions` for the others.

import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

type Api = "openai-completions" | "anthropic-messages";

type Response = {
	thinking?: string;
	text?: string;
	// The arguments of each call of the tool `bash`.
	bash?: readonly { command: string; timeout?: number }[];
	// The reason of OpenRouter or of Anthropic, then that of the vendor behind it.
	// Without a reason, the stream is cut after the content.
	reason?: string;
	native?: string;
	// The explanation that Anthropic adds to a refusal.
	explanation?: string;
};

// The responses to the first request, to the second, and so on.  The last one repeats.
type Behavior = { api: Api; responses: readonly Response[] };

export const BEHAVIORS = {
	"ok": { api: "openai-completions", responses: [{ text: "Done.", reason: "stop" }] },
	"filter-empty": { api: "openai-completions", responses: [{ reason: "content_filter" }] },
	"filter-partial": {
		api: "openai-completions",
		responses: [{ text: "The first half", reason: "content_filter", native: "refusal" }],
	},
	// The filter is only in the reason of the vendor: for Pi, the response is a success.
	"filter-native": { api: "openai-completions", responses: [{ reason: "stop", native: "refusal" }] },
	"filter-native-partial": {
		api: "openai-completions",
		responses: [{ text: "The first half", reason: "stop", native: "refusal" }],
	},
	// A finish reason of Google, which OpenRouter passes on as that of the vendor.
	"filter-google": {
		api: "openai-completions",
		responses: [{ text: "The first half", reason: "stop", native: "SAFETY" }],
	},
	// Nothing tells whether this is a filter.
	"empty": { api: "openai-completions", responses: [{ reason: "stop" }] },
	"empty-first": {
		api: "openai-completions",
		responses: [{ reason: "stop" }, { text: "Done.", reason: "stop" }],
	},
	"filter-after-tool": {
		api: "openai-completions",
		responses: [{ bash: [{ command: "echo tool-output" }], reason: "tool_calls" }, { reason: "content_filter" }],
	},
	// When the calls run together, the second one writes first.
	"two-tools": {
		api: "openai-completions",
		responses: [
			{
				bash: [{ command: "sleep 0.5; echo first >> order" }, { command: "echo second >> order", timeout: 7 }],
				reason: "tool_calls",
			},
			{ text: "Done.", reason: "stop" },
		],
	},
	"filter-in-tool": {
		api: "openai-completions",
		responses: [{ bash: [{ command: "echo never-run" }], reason: "content_filter" }],
	},
	"filter-second": {
		api: "openai-completions",
		responses: [{ text: "Done.", reason: "stop" }, { reason: "content_filter" }],
	},
	"empty-second": {
		api: "openai-completions",
		responses: [{ text: "Done.", reason: "stop" }, { reason: "stop" }],
	},
	"cut-second": {
		api: "openai-completions",
		responses: [{ text: "Done.", reason: "stop" }, { thinking: "Let me think" }, { text: "Done.", reason: "stop" }],
	},
	"claude-refusal-overloaded-second": {
		api: "anthropic-messages",
		responses: [{ text: "Done.", reason: "end_turn" }, { reason: "refusal", explanation: "Declined: an overloaded server" }],
	},
	// What the user saw with Aider: a stream that ends early, then empty responses.
	"cut-then-filter": {
		api: "openai-completions",
		responses: [{ thinking: "Let me think" }, { reason: "content_filter" }],
	},
	"cut": { api: "openai-completions", responses: [{ thinking: "Let me think" }] },
	"claude-ok": { api: "anthropic-messages", responses: [{ text: "Done.", reason: "end_turn" }] },
	"claude-refusal": { api: "anthropic-messages", responses: [{ reason: "refusal" }] },
	"claude-cut-then-refusal": {
		api: "anthropic-messages",
		responses: [{ thinking: "Let me think" }, { reason: "refusal" }],
	},
	// "overloaded" in the free text of a refusal matches Pi's pattern of temporary failures.
	"claude-refusal-overloaded": {
		api: "anthropic-messages",
		responses: [
			{
				text: "The first half",
				reason: "refusal",
				explanation: "Declined: the request describes how a server gets overloaded",
			},
		],
	},
} as const satisfies Record<string, Behavior>;

export type StubModel = keyof typeof BEHAVIORS;

export type StubRequest = { model: string; body: string };

export type Stub = { url: string; requests: readonly StubRequest[]; close: () => void };

// Starts the stub on a free port of the loopback interface.
export async function startStub(): Promise<Stub> {
	const requests: StubRequest[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const body = Buffer.concat(chunks).toString();
			const model = modelOf(body);
			const behavior = Object.entries<Behavior>(BEHAVIORS).find(([name]) => name === model)?.[1];
			if (behavior === undefined) {
				res.writeHead(404).end();
				return;
			}
			const turn = requests.filter((r) => r.model === model).length;
			const response = behavior.responses[Math.min(turn, behavior.responses.length - 1)];
			if (response === undefined) {
				throw new Error(`No response for ${model}`);
			}
			requests.push({ model, body });
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(behavior.api === "anthropic-messages" ? anthropic(model, response) : completions(model, response));
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("The stub has no port");
	}
	return {
		url: `http://127.0.0.1:${address.port}`,
		requests,
		close: () => {
			server.close();
			server.closeAllConnections();
		},
	};
}

// Writes the configuration of Pi in `agentDir`: the models of the stub, and `seats`,
// where the alias of each model is its name.
export function writeConfig(
	agentDir: string,
	url: string,
	seats: Readonly<Record<string, readonly StubModel[]>>,
	defaultSeat?: string,
): void {
	const behaviors = Object.entries<Behavior>(BEHAVIORS);
	const models = behaviors.map(([id, { api }]) => ({ id, api, baseUrl: url, reasoning: true }));
	const providers = { openrouter: { baseUrl: url, apiKey: "stub", models } };
	fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers }));
	const file = {
		default: defaultSeat,
		seats: Object.fromEntries(Object.entries(seats).map(([key, list]) => [key, { name: `AI ${key}`, models: list }])),
		models: Object.fromEntries(behaviors.map(([id]) => [id, { id: `openrouter/${id}` }])),
	};
	fs.writeFileSync(path.join(agentDir, "seats.json"), JSON.stringify(file));
}

function modelOf(body: string): string {
	const request: unknown = JSON.parse(body);
	if (typeof request === "object" && request !== null && "model" in request && typeof request.model === "string") {
		return request.model;
	}
	return "";
}

function completions(model: string, { thinking, text, bash, reason, native }: Response): string {
	const chunk = (choice: object, rest: object = {}) =>
		`data: ${JSON.stringify({ id: "stub", object: "chat.completion.chunk", model, choices: [{ index: 0, ...choice }], ...rest })}\n\n`;
	const usage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
	const calls = bash?.map((args, index) => ({
		index,
		id: `call_${index + 1}`,
		type: "function",
		function: { name: "bash", arguments: JSON.stringify(args) },
	}));
	const delta = {
		role: "assistant",
		content: text ?? "",
		...(thinking === undefined ? {} : { reasoning: thinking }),
		...(calls === undefined ? {} : { tool_calls: calls }),
	};
	const end = [
		chunk({ delta: {}, finish_reason: reason, native_finish_reason: native ?? reason }, { usage }),
		"data: [DONE]\n\n",
	];
	return [chunk({ delta, finish_reason: null }), ...(reason === undefined ? [] : end)].join("");
}

function anthropic(model: string, { thinking, text, reason, explanation }: Response): string {
	const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
	const usage = { input_tokens: 10, output_tokens: 1 };
	const block = (content_block: object, delta: object) => [
		event("content_block_start", { index: 0, content_block }),
		event("content_block_delta", { index: 0, delta }),
		event("content_block_stop", { index: 0 }),
	];
	const details = explanation === undefined ? {} : { stop_details: { type: "refusal", explanation } };
	return [
		event("message_start", {
			message: { id: "stub", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
		}),
		...(thinking === undefined ? [] : block({ type: "thinking", thinking: "" }, { type: "thinking_delta", thinking })),
		...(text === undefined ? [] : block({ type: "text", text: "" }, { type: "text_delta", text })),
		...(reason === undefined
			? []
			: [
					event("message_delta", { delta: { stop_reason: reason, stop_sequence: null, ...details }, usage }),
					event("message_stop", {}),
				]),
	].join("");
}

if (import.meta.main) {
	const { url } = await startStub();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seats-stub-"));
	writeConfig(dir, url, { developer: ["filter-partial", "ok"], judge: ["claude-refusal", "filter-native", "claude-ok"] });
	// The environment of spi names the session directory, which --agent-dir does not change.
	const pi = `pi --agent-dir ${dir} --session-dir ${dir}/sessions --offline -e ${import.meta.dirname}`;
	console.log(`The stub runs until Ctrl+C. In another terminal, on the same host:

The filter alone, with a model of: ${Object.keys(BEHAVIORS).join(", ")}
  ${pi} --model openrouter/filter-partial

The filter, then the next model. The seats are in ${dir}/seats.json:
  ${pi} --model seat/developer`);
}
