// The settings of Pi that apply to the session.
//
// Design: Pi's own reader, and not `pi.getSettings()`, which gives the raw values. The
// reader has the defaults of `retry`, and expands the `~` of `shellPath`.

import { type ExtensionContext, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";

// Reads the files at each call.
export function readSettings(ctx: ExtensionContext): SettingsManager {
	return SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });
}
