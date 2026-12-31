import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { checkConfig, mergeConfigs, parseConfig } from "./config.ts";

function parse(file: object) {
	return parseConfig(JSON.stringify(file));
}

test("the example of this directory is valid", () => {
	const file = path.join(import.meta.dirname, "seats.json");
	const { config, warnings } = parseConfig(fs.readFileSync(file, "utf8"));
	assert.deepEqual([...warnings, ...checkConfig(config)], []);
	assert.equal(config.defaultSeat, "developer");
	assert.deepEqual(config.seats.get("developer"), { name: "AI Developer", aliases: ["opus", "neon"] });
	assert.deepEqual(config.models.get("neon"), { provider: "openrouter", id: "google/gemini-4-neon", level: "off" });
});

test("the id of a model holds the provider, the id at the provider and the level", () => {
	const ids = {
		a: "openrouter/google/gemini-4-neon:xhigh",
		b: "openrouter/vendor/model:free",
		c: "openrouter/vendor/model:free:low",
		d: "anthropic/claude",
	};
	const { config } = parse({ models: Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, { id }])) });
	assert.deepEqual(Object.fromEntries(config.models), {
		a: { provider: "openrouter", id: "google/gemini-4-neon", level: "xhigh" },
		b: { provider: "openrouter", id: "vendor/model:free", level: "off" },
		c: { provider: "openrouter", id: "vendor/model:free", level: "low" },
		d: { provider: "anthropic", id: "claude", level: "off" },
	});
});

test("an entry that is not valid gives a warning, and the others stay", () => {
	const { config, warnings } = parse({
		default: 1,
		seats: {
			"good": { name: "Good", models: ["m"] },
			"a b": { name: "Space", models: ["m"] },
			"text": "text",
			"nameless": { models: ["m"] },
			"empty": { name: "Empty", models: [] },
			"number": { name: "Number", models: ["m", 1] },
		},
		models: { m: { id: "p/m" }, none: {}, bare: { id: "m" }, slash: { id: "/m" }, end: { id: "p/" } },
	});
	assert.deepEqual([...config.seats.keys()], ["good"]);
	assert.deepEqual([...config.models.keys()], ["m"]);
	assert.deepEqual(warnings.map((w) => w.split(":")[0]).sort(), [
		"default",
		"models.bare",
		"models.end",
		"models.none",
		"models.slash",
		"seats.a b",
		"seats.empty",
		"seats.nameless",
		"seats.number",
		"seats.text",
	]);
});

test("a file that is not an object of objects gives a warning", () => {
	for (const text of ["", "[]", "null", '{"seats": []}', '{"models": 1}']) {
		const { config, warnings } = parseConfig(text);
		assert.equal(warnings.length, 1, text);
		assert.equal(config.seats.size + config.models.size, 0);
	}
});

test("names that refer to nothing are found after the merge", () => {
	const base = parse({ default: "dev", models: { m: { id: "p/m" } } }).config;
	const project = parse({ seats: { dev: { name: "Dev", models: ["m", "x"] } } }).config;
	assert.deepEqual(checkConfig(base), ['default: unknown seat "dev"']);
	assert.deepEqual(checkConfig(mergeConfigs(base, project)), ['seats.dev: unknown model "x"']);
});

test("a project replaces whole entries, and the default", () => {
	const base = parse({ default: "a", seats: { a: { name: "A", models: ["m", "n"] }, b: { name: "B", models: ["m"] } } });
	const project = parse({ default: "b", seats: { a: { name: "A2", models: ["n"] } } });
	const { defaultSeat, seats } = mergeConfigs(base.config, project.config);
	assert.equal(defaultSeat, "b");
	assert.deepEqual(Object.fromEntries(seats), {
		a: { name: "A2", aliases: ["n"] },
		b: { name: "B", aliases: ["m"] },
	});
});
