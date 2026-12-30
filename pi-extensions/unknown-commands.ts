// Refuse unknown /commands and Vim-style :commands (or ;commands) instead of
// sending them to the LLM, and make ":" or ";" on an empty prompt act as "/".
import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey } from "@earendil-works/pi-tui";

class SlashEditor extends CustomEditor {
	handleInput(data: string): void {
		// Kitty-protocol terminals send printable keys as CSI-u sequences
		if (this.getText() === "" && [":", ";"].includes(decodePrintableKey(data) ?? data)) data = "/";
		super.handleInput(data);
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setEditorComponent(
			// embedWorkingStatus: keep the default editor's spinner in the border
			(tui, theme, keybindings) => new SlashEditor(tui, theme, keybindings, { embedWorkingStatus: true }),
		);
	});

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive") return { action: "continue" };
		let problem: string | undefined;
		if (/^[:;]/.test(event.text)) {
			// Only reachable by pasting or by inserting ":" or ";" before existing text
			problem = `Not sent: starts with "${event.text[0]}"`;
		} else {
			const match = /^\/([A-Za-z][\w:-]*)(\s|$)/.exec(event.text);
			// Prompt templates and skills are expanded after this hook: let them through
			if (match && !pi.getCommands().some((c) => c.name === match[1])) problem = `Unknown command: /${match[1]}`;
		}
		if (!problem) return { action: "continue" };
		ctx.ui.notify(problem, "error");
		ctx.ui.setEditorText(event.text);
		return { action: "handled" };
	});
}
