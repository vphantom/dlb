// Over SSH, replace the animated "Working" spinner with a static dot: the
// default one redraws its line every 80 ms for as long as the LLM responds.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	if (!process.env.SSH_TTY) return;
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// A single frame starts no animation timer.  Frames are rendered
		// verbatim, so the colour is ours to add.
		ctx.ui.setWorkingIndicator({ frames: [ctx.ui.theme.fg("accent", "#")] });
	});
}
