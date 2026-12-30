// The request that /distill sends to the model, and how it is found again.
//
// Design: the session itself tells whether a call of
// `distill` answers the user, so nothing is held in memory for it.
//
// This file imports types only, so that `node --test` can run it without Pi.
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const REQUEST_TYPE = "distill-request";

// Below this size, the notes and the request cost more than the removal saves:
// /distill does nothing, and the footer shows no reminder.
export const MIN_BYTES = 20 * 1024;

// Make the text of the request.  `tools` names the tools whose calls go.
export function makeRequest(tools: string): string {
	return (
		"Call the distill tool now, alone, and do nothing else. " +
		`It removes the earlier ${tools} calls, with their output and your text and thinking in the same ` +
		"responses. Its notes to self are all that you will know of them: list every file that these calls changed, " +
		"then what you still need for the rest of this conversation."
	);
}

// Find the request of /distill that the current run answers.
//
// Only the latest message to the model counts: a request that the model did not
// follow is void once the user writes something else.
export function findRequest(entries: readonly SessionEntry[]): string | undefined {
	const latest = entries.findLast(
		(e) => e.type === "custom_message" || (e.type === "message" && e.message.role === "user"),
	);
	return latest?.type === "custom_message" && latest.customType === REQUEST_TYPE ? latest.id : undefined;
}
