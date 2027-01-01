// Gives a session a seat: a role with an ordered list of models, where the next
// model takes over from one that a content filter or an outage stops.  Also makes the
// tools of each session safer to leave alone.  README.md has the behavior, the
// configuration and the reasons.
//
// Design:
// - One module per concern.  This one only connects them to Pi.
// - The only `session_start` handler of the extension is here, because the order of its
//   steps matters.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerSeats } from "./selection.ts";
import { checkTools, registerTools } from "./tools.ts";

export default function (pi: ExtensionAPI) {
	registerTools(pi);
	const startSeats = registerSeats(pi);

	pi.on("session_start", async (event, ctx) => {
		await startSeats(event, ctx);
		// Last, because it can throw: the session then still has its seat.
		checkTools(pi);
	});
}
