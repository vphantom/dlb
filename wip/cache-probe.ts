// Test whether a side request made by an extension reuses the session's prompt cache.
//
// The side request repeats the latest session request, adds the model's response to it,
// then a new last message. If the provider serves the repeated part from its cache, a tool
// such as `read` can consult the model before it returns, at little cost.
//
// - Tool `cache_probe`: the side request is made while the tool runs, as `read` would.
//   Ask the model: "call cache_probe" (or "call cache_probe with path FILE").
// - Command `/cache-probe [FILE]`: the side request is made while Pi is idle, as `/offer` would.
//
// FILE is included in the side request, to see what a file costs there.
// With CACHE_PROBE_DIR set, the report and both provider payloads are also written there.
import fs from "node:fs";
import path from "node:path";
import type { AssistantMessage, Message, ToolResultMessage, Usage, UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type AgentMessages = Parameters<typeof convertToLlm>[0];

const MAX_FILE_BYTES = 125 * 1024;
const QUESTION = "[Cache probe: this is a test, do not act on the above. Reply with exactly: OK]";

export default function (pi: ExtensionAPI) {
	// The latest session request: its messages, its provider payload (JSON) and its response.
	let mainContext: AgentMessages | undefined;
	let mainPayload: string | undefined;
	let mainResponse: AssistantMessage | undefined;

	const reset = () => {
		mainContext = undefined;
		mainPayload = undefined;
		mainResponse = undefined;
	};
	pi.on("session_start", async () => reset());
	pi.on("session_compact", async () => reset());

	pi.on("context_with_system", async (event) => {
		mainContext = event.messages.slice();
		mainPayload = undefined;
		mainResponse = undefined;
	});
	pi.on("before_provider_request", (event) => {
		mainPayload = JSON.stringify(event.payload);
	});
	pi.on("message_end", async (event) => {
		if (event.message.role === "assistant") mainResponse = event.message as AssistantMessage;
	});

	async function probe(
		kind: string,
		ctx: ExtensionContext,
		response: AssistantMessage,
		tail: Message[],
		signal: AbortSignal | undefined,
	): Promise<{ report: string; usage: Usage }> {
		if (!ctx.model) throw new Error("cache probe: no model selected");
		if (!mainContext) throw new Error("cache probe: no session request seen yet");

		const messages = [...convertToLlm(mainContext), response, ...tail];
		let sidePayload: string | undefined;
		const started = Date.now();
		const side = await ctx.modelRegistry
			.streamSimple(
				ctx.model,
				{ messages },
				{
					// As the agent loop sets them
					reasoning: !ctx.thinkingLevel || ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
					sessionId: ctx.sessionManager.getSessionId(),
					// Leave the provider's thread state of the real conversation alone
					disableContinuation: true,
					signal,
					onPayload: (payload) => {
						sidePayload = JSON.stringify(payload);
						return undefined;
					},
				},
			)
			.result();
		const elapsed = Date.now() - started;

		const main = response.usage;
		const mainPrompt = main.input + main.cacheRead + main.cacheWrite;
		const sidePrompt = side.usage.input + side.usage.cacheRead + side.usage.cacheWrite;
		let verdict: string;
		if (side.stopReason === "error" || side.stopReason === "aborted") {
			verdict = `FAILED (${side.stopReason}: ${side.errorMessage ?? "no message"})`;
		} else if (main.cacheRead + main.cacheWrite === 0) {
			verdict = "INCONCLUSIVE (the session request was not cached itself: prompt too short, or no caching)";
		} else if (side.usage.cacheRead >= 0.95 * mainPrompt) {
			verdict = "HIT (the whole session request was read from the cache)";
		} else if (side.usage.cacheRead === 0) {
			verdict = "MISS (nothing was read from the cache)";
		} else {
			verdict = `PARTIAL (${Math.round((100 * side.usage.cacheRead) / mainPrompt)}% of the session request was read from the cache)`;
		}

		const tokens = (u: Usage) => `input ${u.input} + cacheRead ${u.cacheRead} + cacheWrite ${u.cacheWrite}`;
		const lines = [
			`cache probe (${kind}): ${verdict}`,
			`model: ${ctx.model.provider}/${ctx.model.id} (${ctx.model.api}), thinking: ${ctx.thinkingLevel ?? "unknown"}`,
			`session request: prompt ${mainPrompt} = ${tokens(main)}`,
			`side request:    prompt ${sidePrompt} = ${tokens(side.usage)}; output ${side.usage.output}; $${side.usage.cost.total.toFixed(4)}; ${elapsed} ms`,
			`expected for a hit: cacheRead near ${mainPrompt}, input + cacheWrite near ${sidePrompt - mainPrompt}`,
			...comparePayloads(mainPayload, sidePayload),
		];
		const report = lines.join("\n");

		const dir = process.env.CACHE_PROBE_DIR;
		if (dir) {
			fs.mkdirSync(dir, { recursive: true });
			fs.appendFileSync(path.join(dir, "report.txt"), `${report}\n\n`);
			if (mainPayload) fs.writeFileSync(path.join(dir, "session-payload.json"), mainPayload);
			if (sidePayload) fs.writeFileSync(path.join(dir, "side-payload.json"), sidePayload);
		}
		return { report, usage: side.usage };
	}

	function body(ctx: ExtensionContext, file: string | undefined): string {
		if (!file) return QUESTION;
		const content = fs.readFileSync(path.resolve(ctx.cwd, file)).subarray(0, MAX_FILE_BYTES).toString("utf-8");
		return `${content}\n\n${QUESTION}`;
	}

	pi.registerTool({
		name: "cache_probe",
		label: "Cache probe",
		description:
			"Diagnostic: test whether a side request reuses the session's prompt cache. Call it only when the user asks for it.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "File to include in the side request" })),
		}),
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			const response = mainResponse;
			const calls = response?.content.filter((c) => c.type === "toolCall") ?? [];
			if (!response || !calls.some((c) => c.id === toolCallId)) {
				throw new Error("cache probe: this call is not in the last response seen");
			}
			// Every call of the response needs a result. The others get a placeholder.
			const text = body(ctx, params.path);
			const tail = calls.map(
				(call): ToolResultMessage => ({
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text: call.id === toolCallId ? text : "[result pending]" }],
					isError: false,
					timestamp: Date.now(),
				}),
			);
			const { report, usage } = await probe("tool", ctx, response, tail, signal);
			if (ctx.hasUI) ctx.ui.notify(report, "info");
			return { content: [{ type: "text", text: report }], details: undefined, usage };
		},
	});

	pi.registerCommand("cache-probe", {
		description: "Test whether a side request reuses the session's prompt cache (argument: file to include)",
		handler: async (args, ctx) => {
			const response = mainResponse;
			if (!response || response.stopReason !== "stop") {
				ctx.ui.notify("cache probe: needs a completed response first; send a prompt, then retry", "error");
				return;
			}
			try {
				const user: UserMessage = {
					role: "user",
					content: [{ type: "text", text: body(ctx, args.trim() || undefined) }],
					timestamp: Date.now(),
				};
				ctx.ui.notify("cache probe: side request sent...", "info");
				const { report } = await probe("command", ctx, response, [user], ctx.signal);
				ctx.ui.notify(report, "info");
			} catch (err) {
				ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
			}
		},
	});
}

// Compare the provider payloads of the session request and of the side request. The session
// request must be a prefix of the side request: same parameters, same leading messages.
function comparePayloads(mainJson: string | undefined, sideJson: string | undefined): string[] {
	if (!mainJson || !sideJson) return ["payloads: not captured"];
	const main = normalize(JSON.parse(mainJson));
	const side = normalize(JSON.parse(sideJson));
	if (!isRecord(main) || !isRecord(side)) return ["payloads: not objects"];

	const lines: string[] = [];
	const same: string[] = [];
	const short = (value: unknown) => {
		const text = JSON.stringify(value) ?? "absent";
		return text.length > 60 ? `${text.slice(0, 60)}...` : text;
	};
	for (const key of new Set([...Object.keys(main), ...Object.keys(side)])) {
		const a = main[key];
		const b = side[key];
		if (JSON.stringify(a) === JSON.stringify(b)) {
			same.push(key);
		} else if (Array.isArray(a) && Array.isArray(b)) {
			let n = 0;
			while (n < a.length && n < b.length && JSON.stringify(a[n]) === JSON.stringify(b[n])) n++;
			lines.push(
				n === a.length
					? `payload.${key}: the session's ${a.length} items lead the side request's ${b.length}`
					: `payload.${key}: DIFFERS at item ${n} (session has ${a.length}, side has ${b.length}): ${short(a[n])} / ${short(b[n])}`,
			);
		} else {
			lines.push(`payload.${key}: DIFFERS: ${short(a)} / ${short(b)}`);
		}
	}
	lines.push(`payload, same in both: ${same.join(", ") || "nothing"}`);
	return lines;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Drop cache markers, which move from one request to the next and are not part of the cached
// content. A string that carried a marker was turned into a lone text part: turn it back.
function normalize(value: unknown): unknown {
	if (Array.isArray(value)) {
		const items = value.map(normalize);
		const only = items[0];
		if (
			items.length === 1 &&
			isRecord(only) &&
			only.type === "text" &&
			typeof only.text === "string" &&
			Object.keys(only).length === 2
		) {
			return only.text;
		}
		return items;
	}
	if (isRecord(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			if (key !== "cache_control") out[key] = normalize(item);
		}
		return out;
	}
	return value;
}
