import assert from "node:assert/strict";
import { test } from "node:test";

import { findProblem } from "./commands.ts";

const NAMES = ["distill", "skill:review"];

function check(expected: string | undefined, texts: readonly string[]): void {
	for (const text of texts) {
		assert.equal(findProblem(NAMES, text), expected, JSON.stringify(text));
	}
}

test("a prompt is sent", () => {
	check(undefined, ["", "hello", "see /nope", " /nope", "a: b; c"]);
});

test("a known command is sent, with or without arguments", () => {
	check(undefined, ["/distill", "/distill now", "/distill\nnow", "/skill:review", "/skill:review file.ts"]);
});

test("an unknown command is refused, with or without arguments", () => {
	check("Unknown command: /nope", ["/nope", "/nope now", "/nope\nnow"]);
});

test("the full name must match, in the same case", () => {
	check("Unknown command: /dist", ["/dist"]);
	check("Unknown command: /distills", ["/distills"]);
	check("Unknown command: /Distill", ["/Distill"]);
	check("Unknown command: /skill:nope", ["/skill:nope"]);
});

test("a path or a comment is not a command", () => {
	check(undefined, ["/", "/ nope", "/etc/hosts is wrong", "/nope.txt", "// nope", "/* nope */", "/2"]);
});

test("a text that starts with a colon or a semicolon is refused", () => {
	check('Not sent: starts with ":"', [":", ":w", ":distill"]);
	check('Not sent: starts with ";"', [";", ";w", ";distill"]);
});
