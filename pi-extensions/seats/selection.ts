// The seat of the session: its selection, its fallback models, the status line and
// the command `/seat`.
//
// Design:
// - Each seat is a virtual model `seat/<key>`, so Pi stores and restores the selection.
// - The session branch is the only state: the bans are computed for each request.
// - Pi names the seat in the system prompt and in the footer.  The system prompt of
//   each request and the status line name the model instead.
// - The caller runs `startSeats`, because the order at the start of a session matters
//   and belongs in one place: index.ts.

import fs from "node:fs";
import path from "node:path";
import { type Api, type AssistantMessage, isRetryableAssistantError, type Model } from "@earendil-works/pi-ai";
import {
	CONFIG_DIR_NAME,
	type CompactionResult,
	compact,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	type SessionBeforeCompactEvent,
	type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";

import { type Ban, findBans, isEmpty, isFiltered, modelName, successor, usable } from "./bans.ts";
import { ALL_LEVELS, checkConfig, EMPTY, type Level, mergeConfigs, type Parsed, parseConfig, type Seat } from "./config.ts";
import { readSettings } from "./settings.ts";

const PROVIDER = "seat";
const FILE = "seats.json";
const CONTINUE = "The previous response was lost. Continue the task.";

type Candidate = { provider: string; id: string; alias: string; level: Level; model: Model<Api> };

type Summary = { ok: true; value: CompactionResult } | { ok: false; error: string };

function readConfig(file: string): Parsed {
	if (!fs.existsSync(file)) {
		return { config: EMPTY, warnings: [] };
	}
	const { config, warnings } = parseConfig(fs.readFileSync(file, "utf8"));
	return { config, warnings: warnings.map((text) => `${file}: ${text}`) };
}

// In print mode, there is only stderr.
function tell(ctx: ExtensionContext, type: "info" | "warning", text: string): void {
	if (ctx.hasUI) {
		ctx.ui.notify(text, type);
	} else {
		console.error(text);
	}
}

function bansOf(ctx: ExtensionContext): ReadonlyMap<string, Ban> {
	const responses = ctx.sessionManager
		.getBranch()
		.flatMap((entry) => (entry.type === "message" && entry.message.role === "assistant" ? [entry.message] : []));
	return findBans(isRetryableAssistantError, Date.now(), responses);
}

function describeBan(ban: Ban | undefined): string {
	if (ban === undefined) {
		return "";
	}
	switch (ban.cause) {
		case "filter":
			return " (banned: content filter)";
		case "failures":
			return ` (banned: failures, until ${new Date(ban.until).toLocaleString()})`;
		default: {
			const never: never = ban;
			throw new Error(`Unknown ban: ${JSON.stringify(never)}`);
		}
	}
}

// The wording of Pi, which names the seat there.
function describeModel({ name, id, provider }: Model<Api>): string {
	const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
	return `You are powered by the model ${name} (${details}).`;
}

function seatOf(model: { provider: string; id: string } | undefined): string | undefined {
	return model?.provider === PROVIDER ? model.id : undefined;
}

// The command line of Pi names a model, which has priority over the default seat.
function hasModelFlag(): boolean {
	return process.argv.some((arg) => arg === "--model" || arg === "--provider");
}

// Registers the seats of the user.  Gives the function to run at each `session_start`,
// which adds the seats of the project and selects the seat of the session.
//
// `onSelect` runs when the session gets a seat: by a command, by the menu of the models,
// or at the start of an empty session.  Not when a session is resumed with its seat.
export function registerSeats(
	pi: ExtensionAPI,
	onSelect: (seat: Seat, ctx: ExtensionContext) => void,
): (event: SessionStartEvent, ctx: ExtensionContext) => Promise<void> {
	const global = readConfig(path.join(getAgentDir(), FILE));
	let config = global.config;
	// True while `startSeats` selects again the seat that the session already had.
	let resuming = false;

	// The models of the seat that Pi knows, in order of preference.
	function candidates(key: string, ctx: ExtensionContext): readonly Candidate[] {
		return (config.seats.get(key)?.aliases ?? []).flatMap((alias) => {
			const ref = config.models.get(alias);
			const model = ref && ctx.modelRegistry.find(ref.provider, ref.id);
			return ref && model ? [{ ...ref, alias, model }] : [];
		});
	}

	// The model of the seat that the next request goes to.
	function nextModel(key: string | undefined, ctx: ExtensionContext): Candidate | undefined {
		return key === undefined ? undefined : usable(bansOf(ctx), candidates(key, ctx))[0];
	}

	// Shows `developer(opus)` in the status line: Pi's footer has only the key of the seat
	// before the first response, and then the model of the last response.
	function showStatus(key: string | undefined, ctx: ExtensionContext): void {
		if (ctx.hasUI) {
			const text = key === undefined ? undefined : `${key}(${nextModel(key, ctx)?.alias ?? "no model"})`;
			ctx.ui.setStatus("seats", text);
		}
	}

	function register(keys: Iterable<string>): void {
		for (const key of keys) {
			pi.registerVirtualModel({
				provider: PROVIDER,
				id: key,
				name: config.seats.get(key)?.name ?? key,
				// Not used, but Pi would change the level of the session to one of the list.
				thinkingLevels: ALL_LEVELS,
				route(_request, ctx) {
					const next = nextModel(key, ctx);
					if (next === undefined) {
						throw new Error(`No model left for the seat "${key}": see /seat`);
					}
					return { model: next.model, thinkingLevel: next.level };
				},
			});
		}
	}

	async function select(key: string, ctx: ExtensionContext): Promise<boolean> {
		const seat = ctx.modelRegistry.find(PROVIDER, key);
		return seat !== undefined && (await pi.setModel(seat));
	}

	function reportSeat(key: string | undefined, ctx: ExtensionContext): void {
		const seat = key === undefined ? undefined : config.seats.get(key);
		if (seat !== undefined) {
			onSelect(seat, ctx);
		}
	}

	function listSeats(ctx: ExtensionContext): string {
		const bans = bansOf(ctx);
		const describe = (alias: string) => {
			const ref = config.models.get(alias);
			return alias + (ref ? describeBan(bans.get(modelName(ref.provider, ref.id))) : " (unknown)");
		};
		const lines = [...config.seats].map(
			([key, { name, aliases, readonly }]) =>
				`${key === seatOf(ctx.model) ? ">" : " "} ${key}: ${name}${readonly ? " (read-only)" : ""}: ${aliases.map(describe).join(", ")}`,
		);
		return lines.length === 0 ? `No seats in ${path.join(getAgentDir(), FILE)}` : lines.join("\n");
	}

	register(config.seats.keys());

	async function startSeats(event: SessionStartEvent, ctx: ExtensionContext): Promise<void> {
		// Only now does Pi tell whether the project is trusted.
		const project = ctx.isProjectTrusted()
			? readConfig(path.join(ctx.cwd, CONFIG_DIR_NAME, FILE))
			: { config: EMPTY, warnings: [] };
		config = mergeConfigs(global.config, project.config);
		register(project.config.seats.keys());

		const unknown = [...config.models]
			.filter(([, ref]) => ctx.modelRegistry.find(ref.provider, ref.id) === undefined)
			.map(([alias, ref]) => `models.${alias}: Pi does not know ${modelName(ref.provider, ref.id)}`);
		const warnings = [...global.warnings, ...project.warnings, ...checkConfig(config), ...unknown];
		if (warnings.length > 0) {
			tell(ctx, "warning", `Seats:\n${warnings.join("\n")}`);
		}

		const branch = ctx.sessionManager.getBranch();
		const last = branch.findLast((entry) => entry.type === "model_change");
		if (!branch.some((entry) => entry.type === "message")) {
			const starts = event.reason === "new" || event.reason === "startup";
			const free = event.reason === "new" || !hasModelFlag();
			if (starts && free && config.defaultSeat !== undefined && config.seats.has(config.defaultSeat)) {
				await select(config.defaultSeat, ctx);
			}
			if (starts) {
				// Pi does not send `model_select` for `--model`, nor for a seat that /new keeps.
				reportSeat(seatOf(ctx.model), ctx);
			}
		} else if (last?.type === "model_change" && last.provider === PROVIDER && seatOf(ctx.model) === undefined) {
			// Pi could not restore a seat that was not registered yet, or no longer exists.
			if (!config.seats.has(last.modelId)) {
				tell(ctx, "warning", `The seat "${last.modelId}" no longer exists. Choose another one with /seat.`);
			} else if (!hasModelFlag()) {
				resuming = true;
				await select(last.modelId, ctx);
				resuming = false;
			}
		}
		// Pi does not send `model_select` for the model that it restores.
		showStatus(seatOf(ctx.model), ctx);
	}

	pi.on("model_select", (event, ctx) => {
		const key = seatOf(event.model);
		showStatus(key, ctx);
		if (!resuming) {
			reportSeat(key, ctx);
		}
	});

	// A response can add a ban, and /tree can remove one.
	pi.on("turn_end", (_event, ctx) => showStatus(seatOf(ctx.model), ctx));
	pi.on("session_tree", (_event, ctx) => showStatus(seatOf(ctx.model), ctx));

	// Names the model in the system prompt of each request.  Not in `before_agent_start`:
	// a retry of Pi, and the continuation after a filter, stay in the same run.
	pi.on("context_with_system", (event, ctx) => {
		const next = nextModel(seatOf(ctx.model), ctx);
		if (next === undefined) {
			return undefined;
		}
		const model = describeModel(next.model);
		const messages = event.messages.map((m) =>
			m.role === "system" && typeof m.sections?.model === "string" ? { ...m, sections: { ...m.sections, model } } : m,
		);
		return { messages };
	});

	// Pi takes these responses for a success, and does not retry them.
	pi.on("agent_end", (event, ctx) => {
		const key = seatOf(ctx.model);
		const last = event.messages.findLast((message) => message.role === "assistant");
		if (key === undefined || last?.role !== "assistant" || !(isFiltered(last) || isEmpty(last))) {
			return;
		}
		const what = isFiltered(last)
			? `A content filter stopped ${last.model}.`
			: `The response of ${last.model} is empty.`;
		const next = successor(bansOf(ctx), candidates(key, ctx), last);
		if (next === undefined) {
			tell(ctx, "warning", `${what} No model is left for the seat "${key}".`);
			return;
		}
		tell(ctx, "info", `${what} The seat "${key}" continues with ${next.alias}.`);
		pi.sendMessage({ customType: "seats", content: CONTINUE, display: true }, { triggerTurn: true });
	});

	// Pi's own summary, with one model, and with the retries of Pi's settings for a
	// temporary error.
	async function summarize(
		{ model, level }: Candidate,
		event: SessionBeforeCompactEvent,
		ctx: ExtensionContext,
	): Promise<Summary> {
		const responses: Promise<AssistantMessage>[] = [];
		// Stops the retries: the message of a refusal can look like a temporary error.
		const filter = new AbortController();
		const watch = (response: AssistantMessage) => {
			if (isFiltered(response)) {
				filter.abort();
			}
			return response;
		};
		const stream: Parameters<typeof compact>[7] = (m, context, options) => {
			const result = ctx.modelRegistry.streamSimple(m, context, options);
			responses.push(result.result().then(watch));
			return result;
		};
		const { preparation, customInstructions: custom } = event;
		const signal = AbortSignal.any([event.signal, filter.signal]);
		const retry = readSettings(ctx).getRetrySettings();
		const done = compact(preparation, model, undefined, undefined, custom, signal, level, stream, undefined, retry);
		const summary = await done.then(
			(value): Summary => ({ ok: true, value }),
			(e: unknown): Summary => ({ ok: false, error: e instanceof Error ? e.message : String(e) }),
		);
		// Pi takes these responses for a summary.
		const lost = (await Promise.all(responses)).some((r) => isFiltered(r) || isEmpty(r));
		return summary.ok && lost ? { ok: false, error: "a content filter stopped the summary, or it is empty" } : summary;
	}

	pi.on("session_before_compact", async (event, ctx) => {
		const key = seatOf(ctx.model);
		if (key === undefined) {
			return undefined;
		}
		const failures: string[] = [];
		for (const candidate of usable(bansOf(ctx), candidates(key, ctx))) {
			const summary = await summarize(candidate, event, ctx);
			if (summary.ok) {
				return { compaction: summary.value };
			}
			if (event.signal.aborted) {
				return { cancel: true };
			}
			failures.push(`${candidate.alias}: ${summary.error}`);
		}
		tell(ctx, "warning", `No model of the seat "${key}" could make the summary:\n${failures.join("\n")}`);
		return { cancel: true };
	});

	pi.registerCommand("seat", {
		description: "List the seats, or select one: /seat <key>",
		// None for a complete key: with an open menu, Enter would not run the command.
		getArgumentCompletions: (prefix) =>
			config.seats.has(prefix)
				? null
				: [...config.seats]
						.filter(([key]) => key.startsWith(prefix))
						.map(([key, { name }]) => ({ value: key, label: key, description: name })),
		handler: async (args, ctx) => {
			const key = args.trim();
			const seat = config.seats.get(key);
			if (key === "") {
				tell(ctx, "info", listSeats(ctx));
			} else if (seat === undefined) {
				tell(ctx, "warning", `Unknown seat "${key}".\n${listSeats(ctx)}`);
			} else if (await select(key, ctx)) {
				tell(ctx, "info", `Seat: ${seat.name}`);
			} else {
				tell(ctx, "warning", `Pi refused the seat "${key}"`);
			}
		},
	});

	return startSeats;
}
