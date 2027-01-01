// Read-only mode, for conversation rather than security: a bit like Aider's /ask, for
// sessions where the model should explore and discuss, not edit.  The commands are
// `/readonly [on|off]` and its alias `/ro`.
//
// Design:
// - The mode removes WRITE_TOOLS from the active tools, so the model no longer sees
//   them, and a section of the system prompt says why.  In exchange it enables
//   READ_TOOLS, which Pi leaves off by default because bash covers them.  Every other
//   tool, built-in or from an extension, stays as it was.
// - Each change is an entry in the session, shown as a dim line in the transcript.  It
//   lists the tools removed and those enabled, to undo exactly that when leaving the
//   mode.  The mode thus follows the current branch through /tree, /fork, /resume and
//   /reload.
// - Only this module calls `pi.setActiveTools`.
// - The caller runs `restore` at the start of a session, because the order of the steps
//   belongs in one place: index.ts.

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import { isRecord } from "./config.ts";

const WRITE_TOOLS = ["bash", "edit", "write", "powershell"];

const READ_TOOLS = ["grep", "find", "ls"];

// Existing sessions have entries of this type.
const ENTRY_TYPE = "readonly-state";

const STATUS_KEY = "readonly";

// Tag name of the system prompt section
const PROMPT_SECTION = "read_only_mode";

const PROMPT_NOTE =
	"This session is in read-only mode, to explore and discuss without anything being changed: " +
	"the tools that modify files or run commands are disabled until the user enables them. " +
	"Do not use a remaining tool to change anything either. " +
	"When changes come up, describe them briefly or give a plan, " +
	"with short snippets where they help, rather than complete files or diffs.";

type State = {
	readOnly: boolean;
	// Write tools removed when read-only mode was entered
	restore: readonly string[];
	// Read tools enabled when read-only mode was entered: not those already
	// active, which stay when leaving.  Empty for entries of older versions,
	// which do not have it.
	added: readonly string[];
};

const OFF: State = { readOnly: false, restore: [], added: [] };

export type ReadOnlyMode = {
	// Applies the mode recorded on the current branch: off without a record.
	restore: (ctx: ExtensionContext) => void;
	// Changes the mode and records it.  Does nothing when the mode is already that one.
	set: (readOnly: boolean, ctx: ExtensionContext) => void;
};

function parseNames(value: unknown): readonly string[] {
	return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
}

function parseState(data: unknown): State {
	return isRecord(data) && data.readOnly === true
		? { readOnly: true, restore: parseNames(data.restore), added: parseNames(data.added) }
		: OFF;
}

export function registerReadOnly(pi: ExtensionAPI): ReadOnlyMode {
	let state = OFF;

	// Remove the write tools and enable `readTools`; return the tools removed
	// and those enabled.
	//
	// Like leave(), return without touching the tools when there is nothing to
	// change: setting them makes Pi give up on restored tools which are not
	// registered yet, such as those of MCP servers still connecting.
	function enter(readTools: readonly string[]): { removed: readonly string[]; added: readonly string[] } {
		const active = pi.getActiveTools();
		const removed = active.filter((t) => WRITE_TOOLS.includes(t));
		const wanted = readTools.filter((t) => !active.includes(t));
		if (removed.length === 0 && wanted.length === 0) {
			return { removed, added: [] };
		}
		pi.setActiveTools([...active.filter((t) => !WRITE_TOOLS.includes(t)), ...wanted]);
		// Pi ignores the tools it cannot enable, such as excluded ones
		const now = pi.getActiveTools();
		return { removed, added: wanted.filter((t) => now.includes(t)) };
	}

	// Put back the write tools and remove the read tools enabled on entry
	function leave(): void {
		const active = pi.getActiveTools();
		const kept = active.filter((t) => !state.added.includes(t));
		const missing = state.restore.filter((t) => !active.includes(t));
		if (kept.length < active.length || missing.length > 0) {
			pi.setActiveTools([...kept, ...missing]);
		}
	}

	// Show in the footer that the mode is on
	function showStatus(ctx: ExtensionContext): void {
		if (ctx.hasUI) {
			const { theme } = ctx.ui;
			ctx.ui.setStatus(STATUS_KEY, state.readOnly ? theme.fg("warning", theme.inverse("READONLY")) : undefined);
		}
	}

	function set(readOnly: boolean, ctx: ExtensionContext): void {
		if (readOnly === state.readOnly) {
			return;
		}
		if (readOnly) {
			const { removed, added } = enter(READ_TOOLS);
			state = { readOnly: true, restore: removed, added };
		} else {
			leave();
			state = OFF;
		}
		pi.appendEntry<State>(ENTRY_TYPE, state);
		showStatus(ctx);
	}

	// Pi restores the tools from the transcript by itself, but a change only gets
	// there once a run has started, hence the tools set here.
	//
	// Nothing is recorded: after /tree, an entry would start a new branch.
	function restore(ctx: ExtensionContext): void {
		const entry = ctx.sessionManager.getBranch().findLast((e) => e.type === "custom" && e.customType === ENTRY_TYPE);
		const saved = entry?.type === "custom" ? parseState(entry.data) : OFF;
		if (saved.readOnly) {
			// The read tools recorded, not READ_TOOLS: one which was not enabled
			// by the mode would stay when leaving it
			enter(saved.added);
		} else if (state.readOnly) {
			// Leaving a read-only branch for one where the mode is off
			leave();
		}
		state = saved;
		showStatus(ctx);
	}

	async function handler(args: string, ctx: ExtensionCommandContext): Promise<void> {
		const arg = args.trim();
		const want = arg === "" ? !state.readOnly : arg === "on" ? true : arg === "off" ? false : undefined;
		if (want === undefined) {
			ctx.ui.notify(`Unknown argument "${arg}": use /readonly, /readonly on or /readonly off`, "error");
		} else if (want === state.readOnly) {
			ctx.ui.notify(`Read-only mode is already ${want ? "on" : "off"}`, "info");
		} else {
			// The entry's line in the transcript is the feedback
			set(want, ctx);
		}
	}

	pi.registerCommand("readonly", {
		description: "Toggle read-only mode (no edit/write/bash tools; grep/find/ls instead): /readonly [on|off]",
		handler,
	});

	// Not left to the command menu, whose best fuzzy match for "ro" is /reload
	pi.registerCommand("ro", { description: "Alias for /readonly", handler });

	pi.registerEntryRenderer<State>(
		ENTRY_TYPE,
		(entry, _options, theme) =>
			new Text(theme.fg("dim", `Read-only mode ${entry.data?.readOnly ? "on" : "off"}`), 1, 0),
	);

	// A section, not a returned systemPrompt: that one replaces the whole prompt
	// and misses the cache, when Pi only sends the model the sections changed.
	// The options are built anew for each run, so the section goes away with
	// the mode, which Pi tells the model too.
	pi.on("before_agent_start", (event) => {
		if (state.readOnly) {
			event.systemPromptOptions.sections[PROMPT_SECTION] = PROMPT_NOTE;
		}
	});

	pi.on("session_tree", (_event, ctx) => restore(ctx));

	return { restore, set };
}
