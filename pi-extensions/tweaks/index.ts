// Small ergonomic changes to the terminal interface of Pi.
//
// A tweak only affects the user's side of the interface.  It changes nothing that
// the LLM sees or can do, and has no configuration and no saved state.  Anything
// else is an extension of its own.
//
// Design:
// - One function per tweak, with its own handlers and its own conditions, so that
//   a tweak that does not apply cannot disable the others.
// - Pi has only one custom editor: a tweak of the editor must extend SlashEditor.
// - Logic to test is in modules that import nothing from Pi, because `node --test`
//   cannot load Pi.

import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey } from "@earendil-works/pi-tui";

import { findProblem } from "./commands.ts";

// Over SSH, replace the animated "Working" spinner with a static "#": the default
// one redraws its line every 80 ms for as long as the LLM responds.
function useStaticSpinner(pi: ExtensionAPI): void {
	if (!process.env.SSH_TTY) return;
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// A single frame starts no animation timer.  Frames are rendered
		// verbatim, so the colour is ours to add.
		ctx.ui.setWorkingIndicator({ frames: [ctx.ui.theme.fg("accent", "#")] });
	});
}

class SlashEditor extends CustomEditor {
	handleInput(data: string): void {
		// Kitty-protocol terminals send printable keys as CSI-u sequences
		if (this.getText() === "" && [":", ";"].includes(decodePrintableKey(data) ?? data)) data = "/";
		super.handleInput(data);
	}
}

// Make ":" or ";" on an empty prompt act as "/".
function aliasSlash(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setEditorComponent(
			// embedWorkingStatus: keep the default editor's spinner in the border
			(tui, theme, keybindings) => new SlashEditor(tui, theme, keybindings, { embedWorkingStatus: true }),
		);
	});
}

// Put mistyped commands back in the editor instead of sending them to the LLM.
function refuseUnknownCommands(pi: ExtensionAPI): void {
	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive") return { action: "continue" };
		const names = pi.getCommands().map((c) => c.name);
		const problem = findProblem(names, event.text);
		if (problem === undefined) return { action: "continue" };
		ctx.ui.notify(problem, "error");
		ctx.ui.setEditorText(event.text);
		return { action: "handled" };
	});
}

export default function (pi: ExtensionAPI) {
	useStaticSpinner(pi);
	aliasSlash(pi);
	refuseUnknownCommands(pi);
}
