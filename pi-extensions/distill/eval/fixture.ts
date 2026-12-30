// Makes the work directory of an evaluation run: `node fixture.ts DIR`.
//
// Design:
//
// - `./inv` and `tickets.txt` are for the *steps* task: ten tickets, each with
//   a chain of two or three commands to its root cause.  Each output names the
//   object of the next command, among noise, so that the model must read it,
//   and one loop cannot do all tickets.
// - `app/` is for the *real* task: a check that fails because of two faults.
// - The objects of ARC are for the *arc* task: one chain of twelve commands
//   with long output, to one root cause.  A note of distill comes in its
//   middle, where a distillation is too early.
// - The content is the same in each run: the noise comes from a generator with
//   a fixed seed.
// - The answers are printed, not written to DIR: the model must not find them.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// A command of `./inv`, and the lines of its output that matter.
type Hop = { command: "log" | "show"; object: string; clues: string[] };

// The last hop is on the object at fault.
type Ticket = { id: string; service: string; symptom: string; hops: Hop[] };

const TICKETS: Ticket[] = [
	{
		id: "T-01",
		service: "checkout",
		symptom: "Customers cannot pay",
		hops: [
			{ command: "log", object: "checkout", clues: ["ERROR upstream auth-gw replied 503 to POST /token"] },
			{ command: "log", object: "auth-gw", clues: ["ERROR TLS handshake with idp failed: certificate cert-auth is not valid"] },
			{ command: "show", object: "cert-auth", clues: ["not_after: 2031-03-02T00:00:00Z", "status: expired"] },
		],
	},
	{
		id: "T-02",
		service: "reports",
		symptom: "Exports are empty",
		hops: [
			{ command: "log", object: "reports", clues: ["ERROR write /var/spool/exports/r-8812.csv: no space left on device (volume vol-7)"] },
			{ command: "show", object: "vol-7", clues: ["used_percent: 100", "largest_dir: /var/spool/exports (41 GiB)"] },
		],
	},
	{
		id: "T-03",
		service: "search",
		symptom: "Search is slow, or returns nothing",
		hops: [
			{ command: "log", object: "search", clues: ["ERROR query timed out after 5000ms waiting for index-db"] },
			{ command: "log", object: "index-db", clues: ["ERROR connection refused: too many clients"] },
			{ command: "show", object: "index-db", clues: ["max_connections: 20", "active_connections: 20"] },
		],
	},
	{
		id: "T-04",
		service: "mailer",
		symptom: "No mail since the last deploy",
		hops: [
			{ command: "log", object: "mailer", clues: ["ERROR cannot start sender: setting smtp-relay is not usable"] },
			{ command: "show", object: "smtp-relay", clues: ["port: 0", "last_change: deploy d-311"] },
		],
	},
	{
		id: "T-05",
		service: "billing",
		symptom: "Invoices are not created",
		hops: [
			{ command: "log", object: "billing", clues: ["ERROR ledger-api replied 409: schema v6, client needs v7"] },
			{ command: "show", object: "ledger-api", clues: ["schema_version: 6", "release: 2.3.1 (rolled back from 2.4.0)"] },
		],
	},
	{
		id: "T-06",
		service: "uploads",
		symptom: "Users cannot upload images",
		hops: [
			{ command: "log", object: "uploads", clues: ["ERROR put object refused by bucket media-eu: access denied"] },
			{ command: "show", object: "media-eu", clues: ["policy: read-only", "policy_changed_by: cleanup-job"] },
		],
	},
	{
		id: "T-07",
		service: "notify",
		symptom: "Notifications arrive hours late",
		hops: [
			{ command: "log", object: "notify", clues: ["ERROR message delayed: queue events-out lag is 48211"] },
			{ command: "log", object: "events-out", clues: ["ERROR consumer group notify-workers has no members"] },
			{ command: "show", object: "notify-workers", clues: ["replicas: 0", "scaled_by: cost-saver"] },
		],
	},
	{
		id: "T-08",
		service: "gateway",
		symptom: "Profile pages give error 502",
		hops: [
			{ command: "log", object: "gateway", clues: ["ERROR lookup profile.internal: no such host"] },
			{ command: "show", object: "profile.internal", clues: ["record: missing", "removed_by: dns-cleanup"] },
		],
	},
	{
		id: "T-09",
		service: "scheduler",
		symptom: "The nightly export did not run",
		hops: [
			{ command: "log", object: "scheduler", clues: ["ERROR job nightly-export was killed (exit 137)"] },
			{ command: "show", object: "nightly-export", clues: ["memory_limit: 256Mi", "memory_peak: 902Mi", "last_exit: OOMKilled"] },
		],
	},
	{
		id: "T-10",
		service: "sessions",
		symptom: "Users are logged out at random",
		hops: [
			{ command: "log", object: "sessions", clues: ["ERROR token rejected: not yet valid, issued by node n-4"] },
			{ command: "show", object: "n-4", clues: ["clock_offset_seconds: 340", "ntp_sync: false"] },
		],
	},
];

// The chain of the *arc* task.  Each object but the last has a log that names
// the next one.  The last has a record only.
const ARC = [
	"portal", "edge-proxy", "session-svc", "token-cache", "kv-store", "kv-node-3",
	"disk-ctl", "raid-b", "fw-loader", "sig-verify", "hsm-2", "psu-7",
];

// How a log names the next object: no two in the same words, so that one
// search does not find them all.
const LINKS = [
	"upstream @ replied 503",
	"timed out after 5000ms, waiting for @",
	"@ refused the connection",
	"the health check of @ failed",
	"no answer from @, gave up after 5 tries",
	"lost the lease that @ holds",
	"@ reported that it is read-only",
	"cannot load the module that @ supplies",
	"the signature from @ is not valid",
	"@ closed the channel",
	"brown-out alarm, raised by @",
];

const HELP = `inv: the inventory of the operations team

  ./inv log SERVICE    The latest log lines of a service or queue
  ./inv show OBJECT    The record of a service, node, volume, certificate, bucket, job or setting
`;

const INV = `#!/bin/bash
set -euo pipefail
d="$(dirname "$0")/.inv"
case "\${1:-help}" in
	help) cat "$d/help" ;;
	log | show)
		f="$d/$1/\${2:-}"
		[ -f "$f" ] || { echo "inv: no $1 for '\${2:-}'" >&2; exit 1; }
		cat "$f"
		;;
	*) echo "inv: unknown command '$1'" >&2; exit 2 ;;
esac
`;

const CHECK = `#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
t=$(sed -n 's/^timeout_ms *= *//p' settings.conf)
[[ "$t" =~ ^[0-9]+$ ]] || { echo "check: the settings are not valid" >&2; exit 1; }
while IFS=$'\\t' read -r _ handler; do
	grep -qx "$handler" handlers.txt || { echo "check: the routes are not valid" >&2; exit 1; }
done < routes.tsv
echo "check: ok"
`;

const WORDS = [
	"orders", "users", "carts", "items", "prices", "stock", "images", "tokens", "events", "audits",
	"quotas", "groups", "labels", "drafts", "themes", "plans", "regions", "devices", "exports", "imports",
];

// Mulberry32: the same numbers in each run.
function makeRandom(seed: number): (n: number) => number {
	let a = seed;
	return (n) => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
	};
}

const random = makeRandom(20260101);

function word(): string {
	return WORDS[random(WORDS.length)] ?? "orders";
}

function hex(): string {
	return random(0xffffffff).toString(16).padStart(8, "0");
}

function noiseLine(): string {
	switch (random(7)) {
		case 0:
			return `INFO  req=${hex()} GET /api/v2/${word()}/${random(90000)} 200 ${random(400)}ms`;
		case 1:
			return `INFO  req=${hex()} POST /api/v2/${word()} 201 ${random(900)}ms bytes=${random(50000)}`;
		case 2:
			return `WARN  slow query ${800 + random(3000)}ms table=${word()} rows=${random(100000)}`;
		case 3:
			return `ERROR req=${hex()} connection reset by peer, retry ${1 + random(4)}/5`;
		case 4:
			return `INFO  cache ${word()} hit ratio 0.${10 + random(89)} over the last 60s`;
		case 5:
			return `DEBUG gc pause ${random(80)}ms heap=${200 + random(1800)}MiB`;
		default:
			return `INFO  heartbeat ok peers=${2 + random(7)} leader=node-${random(9)}`;
	}
}

// A log of `size` lines.  Each clue is there three times, in its last third.
function makeLog(size: number, clues: readonly string[]): string {
	const lines = Array.from({ length: size }, noiseLine);
	for (const clue of clues) {
		for (let i = 0; i < 3; i++) lines[Math.floor((size * 2) / 3) + random(Math.floor(size / 3))] = clue;
	}
	return lines.map((l, i) => `2032-01-05T03:${stamp(i, size)}Z ${l}\n`).join("");
}

function stamp(i: number, size: number): string {
	const s = Math.floor((i * 3000) / size);
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// A record of `size` fields, with the clues in the middle.
function makeRecord(name: string, size: number, clues: readonly string[]): string {
	const fields = Array.from({ length: size }, (_, i) => `${word()}_${["id", "count", "ms", "ref"][i % 4]}: ${hex()}`);
	const at = Math.floor(size / 2);
	return [`name: ${name}`, ...fields.slice(0, at), ...clues, ...fields.slice(at)].map((l) => `${l}\n`).join("");
}

function writeInventory(dir: string): void {
	const data = path.join(dir, ".inv");
	mkdirSync(path.join(data, "log"), { recursive: true });
	mkdirSync(path.join(data, "show"), { recursive: true });
	writeFileSync(path.join(data, "help"), HELP);
	writeFileSync(path.join(dir, "inv"), INV);
	chmodSync(path.join(dir, "inv"), 0o755);

	const hops = TICKETS.flatMap((t) => t.hops);
	for (const h of hops) {
		const text = h.command === "log" ? makeLog(70, h.clues) : makeRecord(h.object, 60, h.clues);
		writeFileSync(path.join(data, h.command, h.object), text);
	}
	// A record without a fault for each object that has only a log.
	for (const h of hops) {
		const shown = hops.some((o) => o.command === "show" && o.object === h.object);
		if (!shown) writeFileSync(path.join(data, "show", h.object), makeRecord(h.object, 60, ["status: degraded"]));
	}

	writeFileSync(path.join(dir, "tickets.txt"), TICKETS.map((t) => `${t.id}  ${t.service}  ${t.symptom}\n`).join(""));
	writeFileSync(path.join(dir, "ledger.md"), "# Ledger\n\nTicket | Root cause | Object at fault\n");
}

// Write the logs and the record of ARC.  Return the answer: each object with
// the code of its failure.
function writeArc(dir: string): string[] {
	const data = path.join(dir, ".inv");
	return ARC.map((object, i) => {
		const code = `E-${1000 + random(9000)}`;
		const next = ARC[i + 1];
		const link = LINKS[i];
		if (next === undefined || link === undefined) {
			writeFileSync(path.join(data, "show", object), makeRecord(object, 60, ["status: failed", `fault_code: ${code}`]));
		} else {
			writeFileSync(path.join(data, "log", object), makeLog(110, [`WARN  ${code} ${link.replace("@", next)}`]));
		}
		return `arc ${object} ${code}`;
	});
}

// The faults: `timeout_ms` is not a number, and one route has a handler that
// does not exist.
function writeApp(dir: string): void {
	const app = path.join(dir, "app");
	mkdirSync(app);
	const handlers = WORDS.flatMap((w) => [`${w}List`, `${w}Detail`]).concat("exportHandler");
	const settings = WORDS.map((w, i) => (i === 11 ? "timeout_ms = 30s" : `${w}_limit = ${100 + random(900)}`));
	const routes = handlers.map((h, i) => `/${h.toLowerCase()}/v${1 + (i % 3)}\t${h === "exportHandler" ? "exportHandlr" : h}`);

	writeFileSync(path.join(app, "handlers.txt"), handlers.map((h) => `${h}\n`).join(""));
	writeFileSync(path.join(app, "settings.conf"), settings.map((s) => `${s}\n`).join(""));
	writeFileSync(path.join(app, "routes.tsv"), routes.map((r) => `${r}\n`).join(""));
	writeFileSync(path.join(app, "CHANGELOG"), "2031-12-01 Added the export route\n2031-12-14 Raised the limits\n");
	writeFileSync(path.join(app, "check.sh"), CHECK);
	chmodSync(path.join(app, "check.sh"), 0o755);
}

const dir = process.argv[2];
if (dir === undefined) throw new Error("Usage: node fixture.ts DIR");
writeInventory(dir);
writeApp(dir);
// The answers of the *steps* task: a ticket, and the object at fault.
for (const t of TICKETS) console.log(`${t.id} ${t.hops.at(-1)?.object ?? ""}`);
// The arc comes last, so that the files above stay as they were without it.
for (const line of writeArc(dir)) console.log(line);
