// Gives a session a seat: a role with an ordered list of models, where the next
// model takes over from one that a content filter or an outage stops.  Also gives each
// session a read-only mode, and makes its tools safer to leave alone.  README.md has the
// behavior, the configuration and the reasons.
//
// Design:
// - One module per concern.  This one only connects them to Pi and to each other.
// - The only `session_start` handler of the extension is here, because the order of its
//   steps matters.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerReadOnly } from "./readonly.ts";
import { registerSeats } from "./selection.ts";
import { prepareTools } from "./tools.ts";

export default function (pi: ExtensionAPI) {
	const registerTools = prepareTools(pi);
	const readOnly = registerReadOnly(pi);
	const startSeats = registerSeats(pi, (seat, ctx) => readOnly.set(seat.readonly, ctx));

	pi.on("session_start", async (event, ctx) => {
		registerTools(ctx);
		// Before the seat, whose selection can change the mode.
		readOnly.restore(ctx);
		await startSeats(event, ctx);
	});
}
