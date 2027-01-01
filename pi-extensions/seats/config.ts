// The configuration of the seats: see README.md, "Configuration".
//
// Design:
// - What is not valid becomes a warning, and the rest stays in use: a typing error
//   in one seat must not stop an unattended run in another.
// - No access to files or to Pi, so that the tests need neither.

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type Level = (typeof LEVELS)[number];

export type ModelRef = { provider: string; id: string; level: Level };

export type Seat = {
	name: string;
	aliases: readonly string[];
	description: string | undefined;
	readonly: boolean;
};

export type Config = {
	defaultSeat: string | undefined;
	seats: ReadonlyMap<string, Seat>;
	models: ReadonlyMap<string, ModelRef>;
};

export type Parsed = { config: Config; warnings: readonly string[] };

export const ALL_LEVELS: readonly Level[] = LEVELS;

export const EMPTY: Config = { defaultSeat: undefined, seats: new Map(), models: new Map() };

export function parseConfig(text: string): Parsed {
	let file: unknown;
	try {
		file = JSON.parse(text);
	} catch (e) {
		return { config: EMPTY, warnings: [e instanceof Error ? e.message : String(e)] };
	}
	if (!isRecord(file)) {
		return { config: EMPTY, warnings: ["not a JSON object"] };
	}
	const warnings: string[] = [];
	const seats = parseEntries(warnings, "seats", parseSeat, file.seats);
	const models = parseEntries(warnings, "models", parseModel, file.models);
	const defaultSeat = typeof file.default === "string" ? file.default : undefined;
	if (file.default !== undefined && defaultSeat === undefined) {
		warnings.push("default: not a string");
	}
	return { config: { defaultSeat, seats, models }, warnings };
}

// The entries of `project` replace those of `base` with the same key.
export function mergeConfigs(base: Config, project: Config): Config {
	return {
		defaultSeat: project.defaultSeat ?? base.defaultSeat,
		seats: new Map([...base.seats, ...project.seats]),
		models: new Map([...base.models, ...project.models]),
	};
}

// The names that refer to nothing.  Only the merged configuration can tell.
export function checkConfig({ defaultSeat, seats, models }: Config): readonly string[] {
	const aliases = [...seats].flatMap(([key, seat]) =>
		seat.aliases.filter((alias) => !models.has(alias)).map((alias) => `seats.${key}: unknown model "${alias}"`),
	);
	const unknown = defaultSeat !== undefined && !seats.has(defaultSeat);
	return unknown ? [`default: unknown seat "${defaultSeat}"`, ...aliases] : aliases;
}

function parseEntries<T>(
	warnings: string[],
	section: string,
	parse: (key: string, value: unknown) => T | string,
	value: unknown,
): ReadonlyMap<string, T> {
	const entries = new Map<string, T>();
	if (value !== undefined && !isRecord(value)) {
		warnings.push(`${section}: not an object`);
		return entries;
	}
	for (const [key, item] of Object.entries(value ?? {})) {
		const entry = parse(key, item);
		if (typeof entry === "string") {
			warnings.push(`${section}.${key}: ${entry}`);
		} else {
			entries.set(key, entry);
		}
	}
	return entries;
}

// The seat, or what is wrong with it.
function parseSeat(key: string, value: unknown): Seat | string {
	if (!/^[\w-]+$/.test(key)) {
		return "a key has letters, digits, - and _ only";
	}
	if (!isRecord(value)) {
		return "not an object";
	}
	const { name, models, description, readonly = false } = value;
	if (typeof name !== "string" || name.trim() === "") {
		return "no name";
	}
	if (!Array.isArray(models) || models.length === 0) {
		return "no models";
	}
	if (description !== undefined && typeof description !== "string") {
		return "the description is not a string";
	}
	if (typeof readonly !== "boolean") {
		return "readonly is not true or false";
	}
	const aliases = models.filter((alias): alias is string => typeof alias === "string");
	return aliases.length === models.length ? { name, aliases, description, readonly } : "a model is not a string";
}

// The model, or what is wrong with it.
function parseModel(_key: string, value: unknown): ModelRef | string {
	if (!isRecord(value) || typeof value.id !== "string") {
		return "no id";
	}
	// The ID can hold more slashes and colons: `openrouter/vendor/model:free`.
	const level = LEVELS.find((l) => String(value.id).endsWith(`:${l}`));
	const full = level === undefined ? value.id : value.id.slice(0, -level.length - 1);
	const slash = full.indexOf("/");
	const [provider, id] = [full.slice(0, Math.max(slash, 0)), full.slice(slash + 1)];
	return provider === "" || id === "" ? "the id must be provider/model" : { provider, id, level: level ?? "off" };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
