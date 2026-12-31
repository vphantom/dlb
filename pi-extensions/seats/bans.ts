// The models that must not be used now, found in the responses of a session branch:
// see README.md, "Bans".
//
// Design:
// - Only types are imported from Pi, so that the tests run without it.  The rule
//   for a temporary error is Pi's own, and comes as an argument.

import type { AssistantMessage } from "@earendil-works/pi-ai";

// `until` is in milliseconds since the epoch.
export type Ban = { cause: "filter" } | { cause: "failures"; until: number };

// In lower case.  The second line has the finish reasons of Google.
const FILTER_REASONS: ReadonlySet<string> = new Set([
	...["content_filter", "refusal", "sensitive"],
	...["safety", "blocklist", "prohibited_content", "spii", "recitation", "model_armor"],
	...["image_safety", "image_prohibited_content", "image_recitation"],
]);

// An error costs a retry of Pi, after a wait that hides a short outage.  An empty
// response costs a full request, at once.
const MAX_ERRORS = 5;
const MAX_EMPTIES = 3;
const FAILURE_BAN_MS = 12 * 60 * 60 * 1000;

// The end of the ban that each failure of the current row can cause.
type Rows = { errors: readonly number[]; empties: readonly number[] };

const NO_ROWS: Rows = { errors: [], empties: [] };

// Whether a content filter stopped the response.
export function isFiltered(response: AssistantMessage): boolean {
	// Pi joins the reason of OpenRouter and that of the vendor: `content_filter.refusal`.
	const reasons = (response.rawStopReason ?? "").toLowerCase().split(".");
	// Google refuses a prompt without a finish reason: Pi has only the text of its own error.
	const blocked =
		response.stopReason === "error" &&
		response.api.startsWith("google-") &&
		(response.errorMessage ?? "").includes("prompt blocked: ");
	return blocked || reasons.some((reason) => FILTER_REASONS.has(reason));
}

// Whether the response is a success without text and without a tool call.  It can be
// a filter that gives no reason, or a failure of the provider.
export function isEmpty(response: AssistantMessage): boolean {
	return response.stopReason === "stop" && response.content.every(isSilent) && !isFiltered(response);
}

// The name of a model in the bans.
export function modelName(provider: string, id: string): string {
	return `${provider}/${id}`;
}

// The bans at the time `now`, by the name of the model.  `responses` has the order of
// the branch.
export function findBans(
	isTemporary: (response: AssistantMessage) => boolean,
	now: number,
	responses: readonly AssistantMessage[],
): ReadonlyMap<string, Ban> {
	const filtered = new Set<string>();
	// A success ends both rows of its model.  An error does not end the row of empty
	// responses, nor the reverse.
	const rows = new Map<string, Rows>();
	for (const response of responses) {
		const name = modelName(response.provider, response.model);
		const row = rows.get(name) ?? NO_ROWS;
		const until = response.timestamp + FAILURE_BAN_MS;
		if (isFiltered(response)) {
			filtered.add(name);
		} else if (isEmpty(response)) {
			if (until > now) {
				rows.set(name, { ...row, empties: [...row.empties, until] });
			}
		} else if (response.stopReason === "error") {
			if (isTemporary(response) && until > now) {
				rows.set(name, { ...row, errors: [...row.errors, until] });
			}
		} else if (response.stopReason !== "aborted") {
			rows.delete(name);
		}
	}
	const bans = new Map<string, Ban>();
	for (const [name, { errors, empties }] of rows) {
		// A ban ends when fewer than the maximum of its failures are recent.
		const ends = [errors.at(-MAX_ERRORS), empties.at(-MAX_EMPTIES)].filter((end) => end !== undefined);
		if (ends.length > 0) {
			bans.set(name, { cause: "failures", until: Math.max(...ends) });
		}
	}
	for (const name of filtered) {
		bans.set(name, { cause: "filter" });
	}
	return bans;
}

// The models to try, in order: those without a ban, then those with a 12-hour ban,
// because a failure of the local network can ban all models.
export function usable<T extends { provider: string; id: string }>(
	bans: ReadonlyMap<string, Ban>,
	models: readonly T[],
): readonly T[] {
	const cause = (model: T) => bans.get(modelName(model.provider, model.id))?.cause;
	return [...models.filter((m) => cause(m) === undefined), ...models.filter((m) => cause(m) === "failures")];
}

// The model that continues after `stopped`, a response that a filter stopped or that
// is empty.  None when the same response would come again without an end:
// - `stopped` is not from a model of the list, so no ban can apply to it.
// - The next model is the one of `stopped`, and it is banned: it is the last resort.
export function successor<T extends { provider: string; id: string }>(
	bans: ReadonlyMap<string, Ban>,
	models: readonly T[],
	stopped: AssistantMessage,
): T | undefined {
	const name = modelName(stopped.provider, stopped.model);
	const nameOf = (model: T) => modelName(model.provider, model.id);
	const next = usable(bans, models)[0];
	const known = models.some((m) => nameOf(m) === name);
	const again = next !== undefined && nameOf(next) === name && bans.has(name);
	return known && !again ? next : undefined;
}

function isSilent(block: AssistantMessage["content"][number]): boolean {
	return block.type === "thinking" || (block.type === "text" && block.text.trim() === "");
}
