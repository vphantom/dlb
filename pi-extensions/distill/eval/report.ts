// Summarises evaluation runs: `node report.ts [-v] OUT...`, with the OUT
// directories of run.sh.
//
// For each run, it prints two lines.  The first has the cost, the number of
// responses, the largest context and the last one in tokens, what a distillation
// would still remove at the end (bash calls, and the size of their output),
// and checks.txt.  The second has the run as a sequence:
//
//   b  a bash call          B  a bash call that changes a file (>>, sed -i, tee)
//   r  read                 e  edit                 w  write
//   D[12c 31.8KB]  a distill call, with what it removed
//   *  the extension added its note to a result of this response
//   .  a response without calls                     /  the next prompt
//
// The calls of one response are together, and a space separates responses.
// With -v, each response follows, with its calls and its text.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

type Call = { name: string; argument: string };

type Step =
	| { kind: "prompt" }
	| { kind: "response"; context: number; cost: number; calls: Call[]; text: string; error: string }
	| { kind: "result"; tool: string; text: string }
	| { kind: "note"; text: string };

// The events are external data: each field is narrowed where it is read.
function field(o: unknown, key: string): unknown {
	return typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined;
}

function text(v: unknown): string {
	return typeof v === "string" ? v : "";
}

function number(v: unknown): number {
	return typeof v === "number" ? v : 0;
}

function list(v: unknown): unknown[] {
	return Array.isArray(v) ? v : [];
}

function readSteps(file: string): Step[] {
	return readFileSync(file, "utf8")
		.split("\n")
		.flatMap((line) => {
			if (line === "") return [];
			const event: unknown = JSON.parse(line);
			switch (field(event, "type")) {
				case "message_end":
					return toStep(field(event, "message"));
				case "entry_appended":
					return toNote(field(event, "entry"));
				default:
					return [];
			}
		});
}

// The note is the last line of a result that a context_edit replaces.
function toNote(entry: unknown): Step[] {
	if (field(entry, "type") !== "context_edit") return [];
	const last = list(field(field(entry, "replacement"), "content")).at(-1);
	const line = text(field(last, "text")).split("\n").at(-1) ?? "";
	return line.startsWith("[distill: ") ? [{ kind: "note", text: line }] : [];
}

function toStep(message: unknown): Step[] {
	const blocks = list(field(message, "content"));
	const texts = blocks
		.filter((b) => field(b, "type") === "text")
		.map((b) => text(field(b, "text")))
		.join("\n");
	switch (field(message, "role")) {
		case "user":
			return [{ kind: "prompt" }];
		case "assistant": {
			const usage = field(message, "usage");
			const calls = blocks.filter((b) => field(b, "type") === "toolCall").map(toCall);
			const context = number(field(usage, "input")) + number(field(usage, "cacheRead")) + number(field(usage, "cacheWrite"));
			const error = field(message, "stopReason") === "error" ? text(field(message, "errorMessage")) || "error" : "";
			return [{ kind: "response", context, cost: number(field(field(usage, "cost"), "total")), calls, text: texts, error }];
		}
		case "toolResult":
			return [{ kind: "result", tool: text(field(message, "toolName")), text: texts }];
		default:
			return [];
	}
}

function toCall(block: unknown): Call {
	const a = field(block, "arguments");
	return { name: text(field(block, "name")), argument: text(field(a, "command")) || text(field(a, "path")) || text(field(a, "notes")) };
}

function letter({ name, argument }: Call): string {
	switch (name) {
		case "bash":
			return />>|sed -i|\btee\b/.test(argument) ? "B" : "b";
		case "read":
			return "r";
		case "edit":
			return "e";
		case "write":
			return "w";
		case "distill":
			return "D";
		default:
			return "?";
	}
}

// What a `distill` result says that it removed.
function removed(result: string): string {
	const m = /^Removed (\d+) tool calls? .* and output, (.+)\.$/.exec(result);
	return m === null ? "[0]" : `[${m[1]}c ${m[2]}]`;
}

function kilo(n: number): string {
	return `${(n / 1000).toFixed(1)}K`;
}

function summarise(out: string, verbose: boolean): string {
	const steps = readSteps(path.join(out, "events.jsonl"));
	const responses = steps.flatMap((s) => (s.kind === "response" ? [s] : []));
	const distilled = steps.flatMap((s) => (s.kind === "result" && s.tool === "distill" ? [removed(s.text)] : []));

	const sequence: string[] = [];
	const detail: string[] = [];
	let left = { calls: 0, bytes: 0 };
	let nth = 0;
	for (const s of steps) {
		switch (s.kind) {
			case "prompt":
				sequence.push("/");
				detail.push("  / prompt");
				break;
			case "response": {
				const letters = s.calls.map((c) => (c.name === "distill" ? `D${distilled[nth++] ?? "[?]"}` : letter(c)));
				sequence.push(letters.join("") || ".");
				detail.push(`  ${kilo(s.context).padStart(7)}  ${s.text.slice(0, 1500).replaceAll("\n", "\n           ")}`);
				for (const c of s.calls) detail.push(`           ${c.name}: ${c.argument.slice(0, c.name === "distill" ? 800 : 110).replaceAll("\n", " ")}`);
				break;
			}
			case "result":
				if (s.tool === "bash") left = { calls: left.calls + 1, bytes: left.bytes + Buffer.byteLength(s.text) };
				if (s.tool === "distill" && removed(s.text) !== "[0]") left = { calls: 0, bytes: 0 };
				detail.push(`           -> ${s.tool} ${Buffer.byteLength(s.text)}B`);
				break;
			case "note":
				sequence.push(`${sequence.pop() ?? ""}*`);
				detail.push(`           ${s.text}`);
				break;
			default: {
				const never: never = s;
				throw new Error(`Unknown step: ${JSON.stringify(never)}`);
			}
		}
	}

	const checks = path.join(out, "checks.txt");
	const failed = responses.find((r) => r.error !== "");
	const head = [
		path.basename(out),
		...(failed === undefined ? [] : [`FAILED (${failed.error.slice(0, 60)})`]),
		`$${responses.reduce((sum, r) => sum + r.cost, 0).toFixed(3)}`,
		`${responses.length} responses`,
		`peak ${kilo(Math.max(0, ...responses.map((r) => r.context)))}`,
		`end ${kilo(responses.at(-1)?.context ?? 0)}`,
		`left ${left.calls}c ${kilo(left.bytes)}B`,
		existsSync(checks) ? readFileSync(checks, "utf8").trim().replaceAll("\n", "; ") : "no checks",
	].join("  ");
	return [head, `  ${sequence.slice(1).join(" ")}`, ...(verbose ? detail : [])].join("\n");
}

const args = process.argv.slice(2);
const verbose = args.includes("-v");
for (const out of args.filter((a) => a !== "-v")) console.log(summarise(out, verbose));
