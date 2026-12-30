// Read-only mode, for conversation rather than security: a bit like Aider's
// /ask, for sessions where the model should explore and discuss, not edit.
//
// `/readonly` toggles it; `/readonly on` and `/readonly off` set it
// explicitly; `/ro` is an alias.  In read-only mode the write tools
// (WRITE_TOOLS) are removed from the active set, so the model no longer sees
// them, and a system prompt section says why.  The built-in search tools
// (READ_TOOLS), which Pi leaves off by default as bash covers them, are
// enabled in exchange.  Every other tool, built-in or from an extension, is
// left exactly as it was.
//
// Each change is recorded in the session as an entry, shown as a dim line in
// the transcript.  The entry lists the tools removed and those enabled, to
// undo exactly that when leaving the mode, and makes the mode follow the
// current branch through /tree, /fork, /resume and /reload.  The footer shows
// READONLY while the mode is on.
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const WRITE_TOOLS = ["bash", "edit", "write", "powershell"];

const READ_TOOLS = ["grep", "find", "ls"];

const ENTRY_TYPE = "readonly-state";

const STATUS_KEY = "readonly";

// Tag name of the system prompt section
const PROMPT_SECTION = "read_only_mode";

const PROMPT_NOTE =
	"The user turned on read-only mode to explore and discuss without anything being changed: " +
	"the tools that modify files or run commands are disabled until the user enables them. " +
	"Do not use a remaining tool to change anything either. " +
	"When changes come up, describe them briefly or give a plan, " +
	"with short snippets where they help, rather than complete files or diffs.";

interface ReadOnlyState {
	readOnly: boolean;
	// Write tools removed when read-only mode was entered
	restore: string[];
	// Read tools enabled when read-only mode was entered: not those already
	// active, which stay when leaving.  Absent from entries of older versions.
	added?: string[];
}

export default function readOnlyExtension(pi: ExtensionAPI) {
	let state: ReadOnlyState = { readOnly: false, restore: [], added: [] };

	// Remove the write tools and enable `readTools`; return the tools removed
	// and those enabled.
	//
	// Like leaveReadOnly(), return without touching the tools when there is
	// nothing to change: setting them makes Pi give up on restored tools which
	// are not registered yet, such as those of MCP servers still connecting.
	function enterReadOnly(readTools: string[]): { removed: string[]; added: string[] } {
		const active = pi.getActiveTools();
		const removed = active.filter((t) => WRITE_TOOLS.includes(t));
		const wanted = readTools.filter((t) => !active.includes(t));
		if (removed.length === 0 && wanted.length === 0) return { removed, added: [] };

		pi.setActiveTools([...active.filter((t) => !WRITE_TOOLS.includes(t)), ...wanted]);
		// Pi ignores the tools it cannot enable, such as excluded ones
		const now = pi.getActiveTools();
		return { removed, added: wanted.filter((t) => now.includes(t)) };
	}

	// Put back the write tools and remove the read tools enabled on entry
	function leaveReadOnly() {
		const active = pi.getActiveTools();
		const added = state.added ?? [];
		const kept = active.filter((t) => !added.includes(t));
		const missing = state.restore.filter((t) => !active.includes(t));
		if (kept.length < active.length || missing.length > 0) pi.setActiveTools([...kept, ...missing]);
	}

	function setReadOnly(readOnly: boolean) {
		if (readOnly) {
			const { removed, added } = enterReadOnly(READ_TOOLS);
			state = { readOnly: true, restore: removed, added };
		} else {
			leaveReadOnly();
			state = { readOnly: false, restore: [], added: [] };
		}
		pi.appendEntry<ReadOnlyState>(ENTRY_TYPE, state);
	}

	// Show in the footer that the mode is on
	function showStatus(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		const { theme } = ctx.ui;
		ctx.ui.setStatus(STATUS_KEY, state.readOnly ? theme.fg("warning", theme.inverse("READONLY")) : undefined);
	}

	// Apply the state recorded on the current branch; the mode is off without
	// one.  Pi restores the tools from the transcript by itself, but a change
	// only gets there once a run has started, hence the tools set here.
	//
	// Nothing is recorded: after /tree, an entry would start a new branch.
	function sync(ctx: ExtensionContext) {
		let saved: ReadOnlyState | undefined;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === ENTRY_TYPE) {
				saved = entry.data as ReadOnlyState | undefined;
			}
		}

		if (saved?.readOnly) {
			// The read tools recorded, not READ_TOOLS: one which was not enabled
			// by the mode would stay when leaving it
			const added = saved.added ?? [];
			enterReadOnly(added);
			state = { readOnly: true, restore: saved.restore, added };
		} else {
			// Leaving a read-only branch for one where the mode is off
			if (state.readOnly) leaveReadOnly();
			state = { readOnly: false, restore: [], added: [] };
		}
		showStatus(ctx);
	}

	async function handler(args: string, ctx: ExtensionCommandContext) {
		const arg = args.trim();
		const want = arg === "" ? !state.readOnly : arg === "on" ? true : arg === "off" ? false : undefined;
		if (want === undefined) {
			ctx.ui.notify(`Unknown argument "${arg}": use /readonly, /readonly on or /readonly off`, "error");
		} else if (want === state.readOnly) {
			ctx.ui.notify(`Read-only mode is already ${want ? "on" : "off"}`, "info");
		} else {
			// The entry's line in the transcript is the feedback
			setReadOnly(want);
			showStatus(ctx);
		}
	}

	pi.registerCommand("readonly", {
		description: "Toggle read-only mode (no edit/write/bash tools; grep/find/ls instead): /readonly [on|off]",
		handler,
	});

	// Not left to the command menu, whose best fuzzy match for "ro" is /reload
	pi.registerCommand("ro", { description: "Alias for /readonly", handler });

	pi.registerEntryRenderer<ReadOnlyState>(
		ENTRY_TYPE,
		(entry, _options, theme) =>
			new Text(theme.fg("dim", `Read-only mode ${entry.data?.readOnly ? "on" : "off"}`), 1, 0),
	);

	// A section, not a returned systemPrompt: that one replaces the whole prompt
	// and misses the cache, when Pi only sends the model the sections changed.
	// The options are built anew for each run, so the section goes away with
	// the mode, which Pi tells the model too.
	pi.on("before_agent_start", async (event) => {
		if (state.readOnly) event.systemPromptOptions.sections[PROMPT_SECTION] = PROMPT_NOTE;
	});

	pi.on("session_start", async (_event, ctx) => {
		sync(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		sync(ctx);
	});
}
