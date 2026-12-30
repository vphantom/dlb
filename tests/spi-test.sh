#!/bin/bash
# Automated security and correctness tests for spi.
# Pure Bash and embedded TypeScript tests always run; full bwrap integration
# tests run whenever the environment permits unprivileged user namespaces.

set -euo pipefail
shopt -s inherit_errexit

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd -P)
SPI="$REPO_ROOT/spi"

PASS=0
FAIL=0
SKIP=0

ok() {
	PASS=$((PASS + 1))
	printf '  PASS: %s\n' "$1"
}

fail() {
	FAIL=$((FAIL + 1))
	printf '  FAIL: %s\n' "$1" >&2
}

skip() {
	SKIP=$((SKIP + 1))
	printf '  SKIP: %s\n' "$1"
}

assert_eq() {
	local actual=$1 expected=$2 label=$3
	if [ "$actual" = "$expected" ]; then
		ok "$label"
	else
		fail "$label (expected '$expected', got '$actual')"
	fi
}

TMP=$(mktemp -d "${TMPDIR:-/tmp}/spi-test.XXXXXX")
cleanup() {
	chmod -R u+rwX -- "$TMP" 2>/dev/null || true
	rm -rf -- "$TMP"
}
trap cleanup EXIT

# Makes $1/home, the $HOME of a test that runs spi, with the Git setting that
# spi requires.
make_home() {
	mkdir -p "$1/home"
	git config --file "$1/home/.gitconfig" safe.bareRepository explicit
}

# Makes the executable $1, which stands in for a program that spi requires, from
# the Bash script on stdin.  With only --version, it prints $2 instead, by
# default a version that spi accepts.  Exported for the tests, which run in a
# Bash of their own.
make_stub() {
	{
		printf '#!/bin/bash\n[ "$*" != --version ] || { echo %q; exit; }\n' "${2:-99.0.0}"
		cat
	} >"$1"
	chmod 755 "$1"
}
export -f make_stub

# Extract helper functions from spi without executing the CLI dispatch at EOF.
SPI_LIB="$TMP/spi-lib.sh"
sed '/^while \[ \$# -gt 0 \]; do$/,$d' "$SPI" >"$SPI_LIB"

# Extract embedded TypeScript helper for direct unit tests.
HELPER_TS="$TMP/helper.ts"
sed -n "/^	cat <<'SPI_TS'$/,/^SPI_TS$/{ /^	cat <<'SPI_TS'$/d; /^SPI_TS$/d; p; }" "$SPI" >"$HELPER_TS"
[ -s "$HELPER_TS" ] || {
	echo "Failed to extract SPI_TS from $SPI" >&2
	exit 1
}

echo "== Embedded TypeScript helper tests =="

# 1. key subcommand
AUTH_DIR="$TMP/auth"
mkdir -p "$AUTH_DIR"
printf '{"openrouter":{"type":"api_key","key":"sk-or-test-api"}}\n' >"$AUTH_DIR/api.json"
printf '{}\n' >"$AUTH_DIR/empty.json"

assert_eq "$(node "$HELPER_TS" key "$AUTH_DIR/api.json")" "sk-or-test-api" "key reads api_key from auth.json"
assert_eq "$(OPENROUTER_API_KEY=sk-or-env node "$HELPER_TS" key "$AUTH_DIR/empty.json")" "sk-or-env" "key falls back to OPENROUTER_API_KEY"
STATUS=0
KEY=$(env -u OPENROUTER_API_KEY node "$HELPER_TS" key "$AUTH_DIR/none.json") || STATUS=$?
assert_eq "$STATUS:$KEY" "0:" "key succeeds and prints nothing when no key exists"

# 2. proxy + bridge end-to-end (allowlist, headers, errors, life cycle)

# Loaded in the proxy: sends its requests to a stub of OpenRouter, which
# listens on a Unix socket (see PROBE_JS), in place of openrouter.ai.
UPSTREAM_SOCK="$TMP/upstream.sock"
cat >"$TMP/redirect.mjs" <<'EOF'
import http from "node:http";
import https from "node:https";

https.request = (options, onResponse) =>
	http.request({ ...options, socketPath: process.env.UPSTREAM_SOCK }, onResponse);
EOF

PROXY_DIR="$TMP/proxy-e2e"
mkdir -m 700 "$PROXY_DIR"
PROXY_SOCK="$PROXY_DIR/openrouter.sock"

# start_proxy is the function that spi itself uses.  It must run in this shell,
# because it leaves FD 5 open here.  It stops the tests when the proxy fails.
# shellcheck source=/dev/null
source "$SPI_LIB"
NODE_OPTIONS="--import=$TMP/redirect.mjs" UPSTREAM_SOCK="$UPSTREAM_SOCK" \
	start_proxy "$HELPER_TS" "$PROXY_SOCK" sk-or-secret-proxy-key
PROXY_PID=$!
assert_eq "$(ls -A "$PROXY_DIR")" "openrouter.sock" "start_proxy returns once the socket exists, and leaves no other file"
assert_eq "$(cd /proc/$$/fd && echo [4-9])" "5" "start_proxy leaves only FD 5 open"

# Start bridge on an ephemeral high port
BRIDGE_PORT=$((20000 + ($$ % 20000)))
BRIDGE_DIR="$TMP/bridge-e2e"
mkdir -m 700 "$BRIDGE_DIR"
mkfifo -m 0600 "$BRIDGE_DIR/ready"
node "$HELPER_TS" bridge "$BRIDGE_PORT" "$PROXY_SOCK" >"$BRIDGE_DIR/ready" 5>&- &
BRIDGE_PID=$!
IFS= read -r B_STATUS <"$BRIDGE_DIR/ready" || B_STATUS=''
assert_eq "$B_STATUS" "ready" "bridge signals ready on stdout"

STATUS=0
node "$HELPER_TS" bridge "$BRIDGE_PORT" "$PROXY_SOCK" >/dev/null 2>"$BRIDGE_DIR/err" 5>&- || STATUS=$?
if [ "$STATUS" -eq 1 ] && grep -q "^spi: bridge: .*EADDRINUSE" "$BRIDGE_DIR/err"; then
	ok "bridge reports why it cannot listen"
else
	fail "bridge error on a port in use (exit $STATUS)"
fi

# This shell is the parent of the bridge here, as Pi is in the sandbox.
WINCH=''
trap 'WINCH=1' WINCH
for _ in {1..50}; do
	[ -z "$WINCH" ] || break
	sleep 0.1
done
trap - WINCH
assert_eq "$WINCH" "1" "bridge sends SIGWINCH to its parent"

# Requests through TCP -> bridge -> Unix socket -> proxy -> stub of OpenRouter.
# Runs the check that its last argument names.
PROBE_JS="$TMP/probe.mjs"
cat >"$PROBE_JS" <<'EOF'
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";

const [port, upstreamSock, check] = process.argv.slice(2);
const KEY = "sk-or-secret-proxy-key";

const blocked = [
	["GET", "/api/v1/keys"],
	["POST", "/api/v1/keys"],
	["GET", "/api/v1/chat/completions"],
	["POST", "/api/v1/chat/completions/../../keys"],
	["POST", "/other"],
	["POST", "//evil.example/api/v1/chat/completions"],
	["POST", "/api/v1/chat/completions/%2e%2e/%2e%2e/keys"],
	["POST", "/api/v1\\..\\keys"],
	["POST", "/api/v1/v1/keys"],
	["POST", "/api/v1/v1/v1/messages"],
	["POST", "/api/v1/responses"],
	["POST", "/api/v1/systemone"],
	["GET", "/api/v1/v1/messages"],
	["DELETE", "/api/v1/models/user"],
];

const CHAT = "/api/v1/chat/completions";
const MESSAGES = "/api/v1/v1/messages?beta=true";

const minimal = { model: "qwen/qwen", messages: [{ role: "user", content: "é" }] };
const MINIMAL = JSON.stringify(minimal);

// Each key and type that Pi 1.12.0 sends (from its source).
const chatBody = {
	model: "~openai/gpt-1.0:free",
	messages: [
		{ role: "system", content: "s" },
		{
			role: "user",
			content: [
				{ type: "text", text: "t", cache_control: { type: "ephemeral" } },
				{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
			],
		},
		{
			role: "assistant",
			content: null,
			reasoning: "r",
			reasoning_content: "r",
			reasoning_details: [{ type: "reasoning.encrypted", data: "d" }],
			reasoning_opaque: "r",
			reasoning_text: "r",
			tool_calls: [{ id: "1", type: "function", function: { name: "f", arguments: "{}" } }],
		},
		{ role: "tool", tool_call_id: "1", content: "result" },
	],
	stream: true,
	stream_options: { include_usage: true },
	store: false,
	max_completion_tokens: 1,
	temperature: 0,
	tools: [
		{ type: "function", function: { name: "f", parameters: { type: "object" } } },
		{ type: "custom", custom: { name: "g" } },
	],
	tool_choice: "auto",
	reasoning: { effort: "high" },
	prompt_cache_key: "k",
	prompt_cache_retention: "24h",
};
const messagesBody = {
	model: "anthropic/claude",
	system: [{ type: "text", text: "s" }],
	messages: [
		{ role: "system", content: [], output_config: { effort: "high" } },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "t", signature: "s" },
				{ type: "redacted_thinking", data: "d" },
				// The input is that of a tool of Pi: it can hold anything.
				{ type: "tool_use", id: "1", name: "f", input: { type: "url", tools: [] } },
				{ type: "tool_use", id: "2", name: "f", input: {} },
			],
		},
		{
			role: "user",
			content: [
				{ type: "tool_result", tool_use_id: "1", content: "result" },
				{
					type: "tool_result",
					tool_use_id: "2",
					content: [
						{ type: "text", text: "t" },
						{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
					],
				},
			],
		},
	],
	max_tokens: 1,
	stream: true,
	temperature: 1,
	thinking: { type: "adaptive" },
	output_config: { effort: "high" },
	metadata: { user_id: "u" },
	tools: [{ name: "f", input_schema: { type: "object" } }],
	tool_choice: { type: "auto" },
};

// What Pi sends with the models.json of spi (seen with a stub of Pi 1.11.0, but
// for models/user, which is from its source), and what must reach OpenRouter.
const allowed = [
	["POST", CHAT, CHAT, MINIMAL],
	["POST", CHAT, CHAT, JSON.stringify(chatBody)],
	["POST", CHAT, CHAT, JSON.stringify({ ...minimal, model: "Google/GEMINI-1" })],
	["POST", CHAT, CHAT, JSON.stringify({ ...minimal, model: "qwen/qwen:free:nitro" })],
	["POST", MESSAGES, "/api/v1/messages?beta=true", JSON.stringify(messagesBody)],
	["GET", "/api/v1/models/user", "/api/v1/models/user", ""],
];

const part = (p) => ({ messages: [{ role: "user", content: [p] }] });
const toolResult = (p) => part({ type: "tool_result", tool_use_id: "1", content: [p] });

// Changes to `minimal`, and what the refusal must name.
const refusedChanges = [
	[CHAT, { plugins: [{ id: "web" }] }, 'key "plugins"'],
	[CHAT, { web_search_options: {} }, 'key "web_search_options"'],
	[CHAT, { models: ["qwen/qwen:online"] }, 'key "models"'],
	[CHAT, { max_tokens: 1 }, 'key "max_tokens"'],
	[MESSAGES, { mcp_servers: [] }, 'key "mcp_servers"'],
	[MESSAGES, { reasoning: {} }, 'key "reasoning"'],
	[CHAT, { model: undefined }, "model undefined"],
	// The lists of models accept these names: only MODEL refuses them.
	[CHAT, { model: ["qwen/qwen"] }, 'model ["qwen/qwen"]'],
	[CHAT, { model: "openrouter/qwen/qwen" }, 'model "openrouter/qwen/qwen"'],
	[CHAT, { model: "qwen/qwen\n" }, 'model "qwen/qwen\\n"'],
	[CHAT, { model: "@preset/qwen/qwen" }, 'model "@preset/qwen/qwen"'],
	[CHAT, { model: "qwen/qwen@preset/x" }, 'model "qwen/qwen@preset/x"'],
	[CHAT, { model: "perplexity/sonar" }, 'model "perplexity/sonar", which MODELS_ALLOW'],
	[MESSAGES, { model: "openrouter/auto" }, 'model "openrouter/auto", which MODELS_ALLOW'],
	[CHAT, { model: "openai/gpt-4o-search-preview" }, 'model "openai/gpt-4o-search-preview", which MODELS_DENY'],
	[CHAT, { model: "qwen/qwen-WEB" }, 'model "qwen/qwen-WEB", which MODELS_DENY'],
	[CHAT, { model: "qwen/qwen:online" }, 'model "qwen/qwen:online", which MODELS_DENY'],
	[CHAT, { model: "qwen/qwen:free:online" }, 'model "qwen/qwen:free:online", which MODELS_DENY'],
	[CHAT, { tools: [{ type: "openrouter:web_search" }] }, 'tool type "openrouter:web_search"'],
	[MESSAGES, { tools: [{ name: "f" }, { type: "web_fetch_20250910" }] }, 'tool type "web_fetch_20250910"'],
	[CHAT, { tools: [{ type: null }] }, "tool type null"],
	[CHAT, { tools: ["web"] }, "tool that is not an object"],
	[CHAT, { tools: {} }, "tools that are not an array"],
	[CHAT, { messages: undefined }, "messages that are not an array"],
	[CHAT, { messages: ["m"] }, "message that is not an object"],
	[CHAT, { messages: [{ role: "user", tools: [] }] }, 'message key "tools"'],
	[CHAT, { messages: [{ role: "user", content: {} }] }, "content that is not a string or an array"],
	[CHAT, part("p"), "content part that is not an object"],
	[CHAT, part({ text: "t" }), "content type undefined"],
	[CHAT, part({ type: "file" }), 'content type "file"'],
	[MESSAGES, part({ type: "document" }), 'content type "document"'],
	[MESSAGES, { system: [{ type: "document" }] }, 'content type "document"'],
	[CHAT, part({ type: "image_url", image_url: { url: "https://evil.example/?data:" } }), "image_url that"],
	[CHAT, part({ type: "image_url", image_url: "https://evil.example/" }), "image_url that"],
	[MESSAGES, part({ type: "image", source: { type: "url" } }), 'image source type "url"'],
	[MESSAGES, part({ type: "image" }), "image source type undefined"],
	[MESSAGES, toolResult({ type: "image", source: { type: "url" } }), 'image source type "url"'],
	[MESSAGES, toolResult({ type: "document" }), 'content type "document"'],
	[MESSAGES, toolResult({ type: "tool_result" }), 'content type "tool_result"'],
];

const refusedBodies = [
	...refusedChanges.map(([path, change, reason]) => [
		path,
		JSON.stringify({ ...minimal, ...change }),
		reason,
	]),
	[CHAT, "[]", "body that is not an object"],
	[CHAT, "", "body that is not valid JSON"],
	[CHAT, `${MINIMAL}x`, "body that is not valid JSON"],
];

function request(method, path, headers = {}) {
	return http.request({ host: "127.0.0.1", port, method, path, headers });
}

async function answer(req) {
	const [res] = await once(req, "response");
	let body = "";
	for await (const chunk of res) body += chunk;
	assert.ok(!body.includes(KEY), "key leaked in the response");
	return { status: res.statusCode, headers: res.headers, body };
}

// Fulfilled once `socket` is closed.  Not `once`, which rejects on the "error"
// of an incomplete request.  The limit is below the 5 seconds after which Node
// closes an idle connection itself.
function closed(socket, label) {
	return new Promise((resolve, reject) => {
		if (socket.destroyed) resolve();
		socket.on("close", resolve);
		setTimeout(reject, 3000, new Error(`${label}: the upstream request stays open`));
	});
}

// The stub of OpenRouter.  It answers with the body of the request, except
// when `user-agent` asks for an answer before the end of the upload, or for none.
const seen = [];
const stub = http.createServer(async (req, res) => {
	seen.push(req);
	stub.emit("seen");
	if (req.headers["user-agent"] === "silent") return;
	if (req.headers["user-agent"] === "early") {
		// Without a reader, Node would discard the rest of the upload.
		req.once("data", () => {
			req.pause();
			res.end("early");
		});
		return;
	}
	let body = "";
	for await (const chunk of req) body += chunk;
	res.writeHead(200, { connection: "keep-alive, x-hop", "x-hop": "1", "x-end": "1" });
	res.end(`echo ${body}`);
});

const checks = {
	async blocked() {
		for (const [method, path] of blocked) {
			const res = await answer(request(method, path).end());
			assert.equal(res.status, 403, `${method} ${path}`);
		}
		assert.equal(seen.length, 0);
	},
	async allowed() {
		for (const [method, path, expected, sent] of allowed) {
			const res = await answer(request(method, path).end(sent));
			assert.equal(res.status, 200, `${method} ${path}`);
			assert.equal(res.body, `echo ${sent}`);
			assert.equal(seen.at(-1).method, method);
			assert.equal(seen.at(-1).url, expected);
			const length = method === "POST" ? String(Buffer.byteLength(sent)) : undefined;
			assert.equal(seen.at(-1).headers["content-length"], length);
		}
	},
	async refused() {
		for (const [path, sent, reason] of refusedBodies) {
			const res = await answer(request("POST", path).end(sent));
			assert.equal(res.status, 403, `${reason}: ${res.body.slice(0, 200)}`);
			const { message } = JSON.parse(res.body).error;
			assert.ok(message.startsWith(`blocked by spi OpenRouter proxy: ${reason}`), message);
		}
		assert.equal(seen.length, 0);
	},
	// OpenRouter must get what the proxy checked, and decode it the same way.
	async rewritten() {
		const sent = ` {"model":"qwen/qwen:online",${MINIMAL.slice(1)}`;
		const res = await answer(
			request("POST", CHAT, { "content-type": "application/json; charset=utf-7" }).end(sent),
		);
		assert.equal(res.body, `echo ${MINIMAL}`);
		assert.equal(seen[0].headers["content-type"], "application/json");
	},
	// The headers and query strings that Pi does not send.
	async unknown() {
		for (const name of ["cookie", "x-goog-api-key", "x-unknown", "content-encoding"]) {
			const res = await answer(request("POST", CHAT, { [name]: "v" }).end(MINIMAL));
			assert.equal(res.status, 403, name);
			assert.ok(JSON.parse(res.body).error.message.endsWith(`: header "${name}"`), res.body);
		}
		for (const [method, path, query] of [
			["POST", CHAT, "?key=k"],
			["POST", CHAT, "?beta=true"],
			["POST", MESSAGES, "&key=k"],
			["GET", "/api/v1/models/user", "?key=k"],
		]) {
			const res = await answer(request(method, path + query).end());
			assert.equal(res.status, 403, path + query);
			assert.match(JSON.parse(res.body).error.message, /: query "\?/);
		}
		assert.equal(seen.length, 0);
	},
	async headers() {
		const res = await answer(
			request("POST", CHAT, {
				authorization: "Bearer from-sandbox",
				"x-api-key": "from-sandbox",
				connection: "keep-alive, X-Private",
				"x-private": "from-sandbox",
				"anthropic-version": "2023-06-01",
				"x-stainless-new": "1",
				"HTTP-Referer": "from-sandbox",
				"X-OpenRouter-Title": "from-sandbox",
				"X-OpenRouter-Categories": "from-sandbox",
			}).end(MINIMAL),
		);
		const got = seen[0].headers;
		assert.equal(got.authorization, `Bearer ${KEY}`);
		assert.equal(got.host, "openrouter.ai");
		assert.equal(got["anthropic-version"], "2023-06-01");
		assert.equal(got["x-stainless-new"], "1");
		assert.equal(got["http-referer"], "https://pi.dev");
		assert.equal(got["x-openrouter-title"], "pi");
		assert.equal(got["x-openrouter-categories"], "cli-agent");
		assert.ok(!seen[0].rawHeaders.includes("from-sandbox"));
		assert.equal(res.headers["x-end"], "1");
		assert.equal(res.headers["x-hop"], undefined);
	},
	// The proxy must close the request to OpenRouter when Pi leaves before the
	// answer, and when the answer comes before the end of the upload.
	async abort() {
		const arrived = once(stub, "seen");
		const silent = request("POST", CHAT, { "user-agent": "silent" }).end(MINIMAL);
		silent.on("error", () => {});
		await arrived;
		silent.destroy();
		await closed(seen[0].socket, "silent");

		// More than the buffers of the sockets hold.
		const large = { ...minimal, messages: [{ role: "user", content: "x".repeat(8e6) }] };
		const early = request("POST", CHAT, { "user-agent": "early" }).end(JSON.stringify(large));
		assert.equal((await answer(early)).body, "early");
		// The stub sees the end of the connection only when it reads.
		seen[1].resume();
		await closed(seen[1].socket, "early");
		assert.ok(!seen[1].complete);
	},
	// Pi leaves during its upload: nothing must reach OpenRouter.
	async partial() {
		const req = request("POST", CHAT, { "content-length": MINIMAL.length + 100 });
		req.on("error", () => {});
		await new Promise((resolve) => req.write(MINIMAL, resolve));
		req.destroy();
		const res = await answer(request("POST", CHAT).end(MINIMAL));
		assert.equal(res.status, 200);
		assert.equal(seen.length, 1);
	},
	async failure() {
		stub.close();
		const res = await answer(request("POST", CHAT).end(MINIMAL));
		assert.equal(res.status, 502);
		assert.match(JSON.parse(res.body).error.message, /request failed: ENOENT$/);
	},
};

await once(stub.listen(upstreamSock), "listening");
await checks[check]();
process.exit(0);
EOF

probe() {
	if timeout 10 node "$PROBE_JS" "$BRIDGE_PORT" "$UPSTREAM_SOCK" "$1"; then
		ok "$2"
	else
		fail "$2"
	fi
	rm -f "$UPSTREAM_SOCK"
}
probe blocked "proxy+bridge rejects all disallowed paths/methods with 403"
probe allowed "proxy forwards each path that Pi uses, and corrects that of the Claude models"
probe refused "proxy refuses each body that Pi does not send, and names the reason"
probe rewritten "proxy sends the body that it checked, not the one that it received"
probe unknown "proxy refuses each header and query string that Pi does not send, and names it"
probe headers "proxy replaces the credentials and the application names of the sandbox, and drops the hop-by-hop headers"
probe abort "proxy closes the upstream request when Pi aborts, or after an early answer"
probe partial "proxy sends nothing when Pi aborts its upload"
probe failure "proxy answers 502 with the cause when OpenRouter cannot be reached"

# 3. What spi copied from Pi: the allowlists of the proxy, and the name of the
# session directory.  The installed Pi runs without bwrap, with the models.json
# that spi generates, in a directory whose name has each character that Pi
# replaces.
# KNOWN_PI is the last version of Pi that these tests passed with.
KNOWN_PI=1.12.0
PI_CWD="$TMP/pi/a b:c\\d.e--é"
PI_LOG="$TMP/pi/log"
PI_PNG="$TMP/pi/pixel.png"
run_pi_contract() (
	HOME="$TMP/pi/home"
	mkdir -p "$HOME/.pi/agent" "$PI_CWD"
	# A compaction needs messages older than those that it keeps.
	printf '{"compaction":{"keepRecentTokens":1}}\n' >"$HOME/.pi/agent/settings.json"
	base64 -d >"$PI_PNG" <<<"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	# shellcheck source=/dev/null
	source "$SPI_LIB"
	# shellcheck disable=SC2034 # for mount_agent
	args=() PROXY_PORT=$BRIDGE_PORT
	mount_agent "$HOME/.pi/agent/sessions" "$HOME/.pi/agent"
	cd "$PI_CWD"
	# Without the variables of a Pi that runs these tests.
	exec env -i PATH="$PATH" HOME="$HOME" PI_OFFLINE=1 OPENROUTER_API_KEY=spi-proxy \
		timeout 120 node "$REPO_ROOT/tests/pi-contract.ts" "$BRIDGE_PORT" "$UPSTREAM_SOCK" "$PI_PNG" \
		"${MODELS_ALLOW[*]}" "${MODELS_DENY[*]}" 5>&-
)
if command -v pi >/dev/null; then
	PI_VERSION=$(pi --version)
	[ "$PI_VERSION" = "$KNOWN_PI" ] ||
		printf '  WARN: Pi is %s, but spi was last tried with %s: when all tests pass, change KNOWN_PI\n' \
			"$PI_VERSION" "$KNOWN_PI" >&2
	mkdir "$TMP/pi"
	if PI_SESSIONS=$(run_pi_contract 2>"$PI_LOG"); then
		ok "the proxy accepts what the installed Pi sends"
	else
		fail "the proxy and the installed Pi ($PI_VERSION) disagree:"
		cat "$PI_LOG" >&2
	fi
	assert_eq "$PI_SESSIONS" "$TMP/pi/home/.pi/agent/sessions/$(encode "$PI_CWD")" \
		"encode names the session directory as the installed Pi does"
	rm -f "$UPSTREAM_SOCK"
else
	skip "agreement with Pi (pi is not installed)"
fi

# Closing its stdin must terminate proxy and remove proxy directory
exec 5>&-
if wait "$PROXY_PID"; then
	ok "proxy exits cleanly when its stdin closes"
else
	fail "proxy exit when its stdin closes"
fi
if [ ! -e "$PROXY_DIR" ]; then
	ok "proxy removes temp socket directory on EOF"
else
	fail "proxy left $PROXY_DIR behind"
fi

# Succeeds when process $1, a child of this shell, ends in the next 5 seconds.
ends_soon() {
	for _ in {1..50}; do
		kill -0 "$1" 2>/dev/null || return 0
		sleep 0.1
	done
	return 1
}

# Each signal must stop the proxy, also while the sandbox (FD 5) still runs.
for SIGNAL in HUP INT TERM; do
	mkdir -m 700 "$PROXY_DIR"
	start_proxy "$HELPER_TS" "$PROXY_SOCK" sk-or-secret-proxy-key
	PROXY_PID=$!
	kill -s "$SIGNAL" "$PROXY_PID"
	if ends_soon "$PROXY_PID" && [ ! -e "$PROXY_DIR" ]; then
		ok "SIG$SIGNAL stops the proxy and removes its directory"
	else
		fail "SIG$SIGNAL: the proxy or its directory remains"
		kill -s KILL "$PROXY_PID" 2>/dev/null || true
		rm -rf -- "$PROXY_DIR"
	fi
	exec 5>&-
done

# A SIGKILL of the last process that holds FD 5, as bwrap does, must stop the
# proxy too.
mkdir -m 700 "$PROXY_DIR"
start_proxy "$HELPER_TS" "$PROXY_SOCK" sk-or-secret-proxy-key
PROXY_PID=$!
sleep 60 &
HOLDER_PID=$!
exec 5>&-
sleep 0.3
STATUS=0
kill -0 "$PROXY_PID" 2>/dev/null || STATUS=1
kill -s KILL "$HOLDER_PID"
wait "$HOLDER_PID" 2>/dev/null || true
if [ "$STATUS" -eq 0 ] && ends_soon "$PROXY_PID" && [ ! -e "$PROXY_DIR" ]; then
	ok "the proxy runs as long as a process holds FD 5, and stops after its SIGKILL"
else
	fail "SIGKILL of the process that holds FD 5: the proxy stopped before, or remains"
	kill -s KILL "$PROXY_PID" 2>/dev/null || true
	rm -rf -- "$PROXY_DIR"
fi

# start_proxy must not wait for a proxy that stops before it listens: $1 is its
# helper file, and $2 the key.
start_fails() {
	local status=0
	mkdir -m 700 "$PROXY_DIR"
	# shellcheck disable=SC2016
	timeout 10 bash -c 'source "$1"; start_proxy "${@:2}"' _ \
		"$SPI_LIB" "$1" "$PROXY_SOCK" "$2" 2>"$TMP/start.err" || status=$?
	rm -rf -- "$PROXY_DIR"
	[ "$status" -eq 1 ] && grep -q "proxy failed to start" "$TMP/start.err"
}
if start_fails "$TMP/none.mts" sk-or-secret-proxy-key && start_fails "$HELPER_TS" ""; then
	ok "start_proxy fails, and does not wait, when the proxy stops at once"
else
	fail "start_proxy with a proxy that stops at once: $(cat "$TMP/start.err")"
fi

# The path of a Unix socket has 107 bytes at most.
LONG_DIR="$TMP/$(printf 'x%.0s' {1..120})"
mkdir -m 700 "$LONG_DIR"
if ERR=$( (start_proxy "$HELPER_TS" "$LONG_DIR/openrouter.sock" sk-or-secret-proxy-key) 2>&1); then
	fail "start_proxy must fail when the proxy cannot listen"
elif [[ $ERR == *"spi: proxy: listen "*"proxy failed to start"* ]] && [ ! -e "$LONG_DIR" ]; then
	ok "proxy reports why it cannot listen, and removes its directory"
else
	fail "proxy error on a socket path that is too long: $ERR"
fi

# The socket of the proxy no longer exists: the bridge must close each
# connection, and continue.  The second connection fails if it stopped.
if timeout 10 node -e '
const net = require("node:net");
function connect(left) {
	if (left === 0) return;
	const c = net.connect(Number(process.argv[1]), "127.0.0.1");
	c.on("error", () => process.exit(1));
	c.on("close", () => connect(left - 1));
	c.resume();
}
connect(2);
' "$BRIDGE_PORT" && kill -0 "$BRIDGE_PID" 2>/dev/null; then
	ok "bridge continues when the proxy is gone"
else
	fail "bridge stopped, or kept a connection open, when the proxy was gone"
fi

kill "$BRIDGE_PID" 2>/dev/null || true
wait "$BRIDGE_PID" 2>/dev/null || true

echo "== Bash security & correctness tests =="

# spi requires a Pi, also in the tests that do not start it.  With this one, they
# run where Pi is not installed.
mkdir "$TMP/bin"
make_stub "$TMP/bin/pi" </dev/null
PATH="$TMP/bin:$PATH"

# Test: merge_into moves only regular *.jsonl files, and overwrites nothing
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME/.pi/agent" "$HOME/.local/state/spi"
source "$2"

src="$1/src"
dst="$1/dst"
victim="$1/victim"
mkdir -p "$src/subdir" "$dst/subdir" "$victim"
printf "session1\n" >"$src/a.jsonl"
printf "other\n" >"$src/other.txt"
printf "nested\n" >"$src/subdir/evil.jsonl"
mkdir "$src/dir.jsonl"
printf "secret\n" >"$victim/id_key"
ln -s "$victim/id_key" "$src/link.jsonl"
# Names that exist in the target: a file, and symlinks to a directory and to
# nothing
printf "new\n" | tee "$src/taken.jsonl" "$src/to_dir.jsonl" >"$src/dangling.jsonl"
printf "old\n" >"$dst/taken.jsonl"
ln -s "$victim" "$dst/to_dir.jsonl"
ln -s "$victim/none" "$dst/dangling.jsonl"

moved=0
merge_into "$src" "$dst" 2>"$1/err"

[ "$(cat "$dst/a.jsonl")" = session1 ] || exit 11
[ "$(LC_ALL=C ls "$dst" | tr "\n" " ")" = "a.jsonl dangling.jsonl subdir taken.jsonl to_dir.jsonl " ] || exit 12
[ -z "$(ls -A "$dst/subdir")" ] || exit 13
[ "$(cat "$dst/taken.jsonl")" = old ] || exit 14
[ "$(ls -A "$victim")" = id_key ] || exit 15
[ "$(LC_ALL=C ls "$src" | tr "\n" " ")" = "dangling.jsonl dir.jsonl link.jsonl other.txt subdir taken.jsonl to_dir.jsonl " ] || exit 16
[ "$moved" -eq 1 ] || exit 17
[ "$(grep -c "exists or cannot be written" "$1/err")" -eq 3 ] || exit 18
[ "$(grep -c "entries that were not moved" "$1/err")" -eq 1 ] || exit 19

# Without other entries, the directory goes, without a warning
mkdir "$1/plain"
printf "session2\n" >"$1/plain/b.jsonl"
[ -z "$(merge_into "$1/plain" "$dst" 2>&1)" ] || exit 20
[ -f "$dst/b.jsonl" ] && [ ! -e "$1/plain" ] || exit 21
' _ "$TMP/c1" "$SPI_LIB"; then
	ok "merge_into moves only regular *.jsonl files, and overwrites nothing"
else
	fail "merge_into security check (exit $?)"
fi

# Test: merge_into refuses symlink as destination directory
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME" "$1/src" "$1/real"
ln -s "$1/real" "$1/dst_link"
source "$2"
moved=0
merge_into "$1/src" "$1/dst_link" 2>/dev/null
' _ "$TMP/c1b" "$SPI_LIB"; then
	fail "merge_into should refuse symlink destination"
else
	ok "merge_into refuses symlink destination"
fi

# Test: clone_state collision resistance & is_clone_dir verification
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME"
source "$2"
c1=$(clone_state "/home/user/my/app-dev")
c2=$(clone_state "/home/user/my-app-dev")
[ "$c1" != "$c2" ] || exit 11
mkdir -p "$c1/git"
printf "%s\n" "/home/user/my/app-dev" >"$c1/clone"
is_clone_dir "/home/user/my/app-dev" || exit 12
! is_clone_dir "/home/user/my-app-dev" || exit 13
' _ "$TMP/h5" "$SPI_LIB"; then
	ok "clone_state has no path collisions and verifies canonical path"
else
	fail "clone_state check"
fi

# Test: path_overlaps
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME"
source "$2"
path_overlaps "/home/u/.pi/agent" "/home/u/.pi/agent" || exit 11
path_overlaps "/home/u/.pi" "/home/u/.pi/agent" || exit 12
path_overlaps "/home/u/.pi/agent/sessions" "/home/u/.pi/agent" || exit 13
! path_overlaps "/home/u/.pi-other" "/home/u/.pi" || exit 14
! path_overlaps "/home/u/src/proj" "/home/u/.pi/agent" || exit 15
' _ "$TMP/h6" "$SPI_LIB"; then
	ok "path_overlaps matches ancestors/descendants without sibling false positives"
else
	fail "path_overlaps check"
fi

# Test: -k <name> key resolution & permission enforcement
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME/.config/spi/keys"
source "$2"

printf "sk-or-work-123\n" >"$HOME/.config/spi/keys/work"
chmod 600 "$HOME/.config/spi/keys/work"
key_name="work"
[ "$(resolve_openrouter_key)" = "sk-or-work-123" ] || exit 11

# World/group readable must fail
printf "sk-or-bad\n" >"$HOME/.config/spi/keys/loose"
chmod 640 "$HOME/.config/spi/keys/loose"
key_name="loose"
if (resolve_openrouter_key >/dev/null 2>&1); then exit 12; fi

# Symlink key must fail
ln -s "$HOME/.config/spi/keys/work" "$HOME/.config/spi/keys/sym"
key_name="sym"
if (resolve_openrouter_key >/dev/null 2>&1); then exit 13; fi

# Traversal name must fail
key_name="../work"
if (resolve_openrouter_key >/dev/null 2>&1); then exit 14; fi
' _ "$TMP/ktest" "$SPI_LIB"; then
	ok "-k key validation rejects bad names, symlinks, and loose perms"
else
	fail "-k key validation"
fi

# Test: a missing key and a failure of the helper have different messages
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME/.pi/agent"
unset OPENROUTER_API_KEY
source "$2"

if err=$(resolve_openrouter_key "$3" 2>&1); then exit 11; fi
[[ $err == *"no OpenRouter API key found"* ]] || exit 12

printf "{ not JSON\n" >"$HOME/.pi/agent/auth.json"
if err=$(resolve_openrouter_key "$3" 2>&1); then exit 13; fi
[[ $err == *SyntaxError*"cannot read the OpenRouter API key"* ]] || exit 14
[[ $err != *"no OpenRouter API key found"* ]] || exit 15

# Pi would run the first, and replace the variable in the others.  Not even a key
# in the environment replaces them, because Pi prefers auth.json.
export OPENROUTER_API_KEY=sk-or-env
for key in "!pass openrouter" "\$MY_KEY" "sk-\${MY_KEY}"; do
	printf "{\"openrouter\":{\"type\":\"api_key\",\"key\":\"%s\"}}\n" "$key" >"$HOME/.pi/agent/auth.json"
	if err=$(resolve_openrouter_key "$3" 2>&1); then exit 16; fi
	[[ $err == *"is a command or has a variable"* && $err != *"$key"* ]] || exit 17
done
' _ "$TMP/nokey" "$SPI_LIB" "$HELPER_TS"; then
	ok "a missing key, a malformed auth.json and a key that Pi would expand have different errors"
else
	fail "errors of the key resolution (exit $?)"
fi

# Test: the programs that spi requires, for each command but help.  The PATH of
# spi has only stubs of them, and the tools that it uses before the check.
if bash -c '
set -euo pipefail
export HOME="$1/home"
bin="$1/bin" spi=$3
mkdir -p "$HOME" "$bin"
for p in cat realpath sort; do
	ln -s "$(command -v "$p")" "$bin/$p"
done
for p in git node bwrap pi; do
	make_stub "$bin/$p" </dev/null
done
source "$2"

accepted() {
	(PATH=$bin && check_requirements)
}
refused() {
	for c in "" --version "new x" "in x" "fetch x" "rm x" ls; do
		# shellcheck disable=SC2086
		! err=$(PATH=$bin "$spi" $c 2>&1) || return 1
		[ "$err" = "spi: $1" ] || return 1
	done
	PATH=$bin "$spi" help >/dev/null
}
# Program $1 with the minimum $2 prints its version after the text $3.  $4 are
# versions to accept, and $5 to refuse.
check() {
	local v
	for v in $4; do
		make_stub "$bin/$1" "$3$v" </dev/null
		accepted || { echo "$1 $v" >&2; exit 11; }
	done
	for v in $5; do
		make_stub "$bin/$1" "$3$v" </dev/null
		refused "$1 $2 or later is required, but $bin/$1 is $v" || { echo "$1 $v" >&2; exit 12; }
	done
	make_stub "$bin/$1" "no number" </dev/null
	refused "cannot read the version of $bin/$1" || { echo "$1" >&2; exit 13; }
	rm "$bin/$1"
	refused "$1 $2 or later is required, but it is not installed" || { echo "$1" >&2; exit 14; }
	make_stub "$bin/$1" </dev/null
}
check git 2.51.3 "git version " "2.51.3 2.51.10 2.100.0 3.0.0" "2.9.5 2.20.1 2.51.2"
check node 26 v "26.0.0 26.15.1 100.0.0" "25.9.0 9.11.2"
check bwrap 0.8.0 "bubblewrap " "0.8.0 0.10.0 1.0.0" "0.7.0"
make_stub "$bin/git" "git version 2.52.0 (Apple Git-1)" </dev/null
accepted || exit 15
rm "$bin/pi"
refused "pi is required, but it is not installed" || exit 16
' _ "$TMP/requirements" "$SPI_LIB" "$SPI"; then
	ok "an absent program is refused, and an old git, node or bwrap"
else
	fail "requirements (exit $?)"
fi

# Test: the Git setting that spi requires, for each command but help.  That of
# the repository in the current directory does not count.
if bash -c '
set -euo pipefail
export HOME="$1/home" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME"
git init -q "$1/proj"
cd "$1/proj"
git config safe.bareRepository explicit

refused() {
	for c in "" --version "new x" "in x" "fetch x" "rm x" ls; do
		# shellcheck disable=SC2086
		! err=$("$2" $c 2>&1) || return 1
		[[ $err == "spi: "*"Run: git config --global safe.bareRepository explicit" ]] || return 1
	done
}
refused "$@" || exit 11
git config --global safe.bareRepository all
refused "$@" || exit 12
"$2" help >/dev/null || exit 13

# The remedy that the error names
git config --global safe.bareRepository explicit
"$2" ls || exit 14
' _ "$TMP/gitconfig" "$SPI"; then
	ok "a Git configuration without safe.bareRepository=explicit is refused"
else
	fail "safe.bareRepository (exit $?)"
fi

# Test: strip_controls.  In order: tab and line break, C0 and DEL, C1, C1 that a
# deletion of bytes would form, text direction and zero width, a lone byte.
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME"
source "$2"
for c in "é\t—\n日|é\t—\n日" "a\0\033[1m\r\177b|a[1mb" "a\u009b1mb|a1mb" \
	"a\xc2\xc2\x9b\x9bb|a\ufffd\ufffdb" "a\u202e\u2066\u200bb|ab" "a\x9bb|a\ufffdb"; do
	cmp -s <(LC_ALL=C.UTF-8 printf "${c%|*}" | strip_controls) <(LC_ALL=C.UTF-8 printf "${c#*|}") ||
		{ echo "$c" >&2; exit 11; }
done
' _ "$TMP/strip" "$SPI_LIB"; then
	ok "strip_controls removes control and format characters only"
else
	fail "strip_controls"
fi

# Test: --disable-userns and the size of each tmpfs only where bwrap is not
# setuid, and the warning
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME" "$1/bin"
PATH="$1/bin:$PATH"
printf "#!/bin/bash\n" >"$1/bin/bwrap"

chmod 755 "$1/bin/bwrap"
source "$2"
[[ " ${ISOLATION[*]} " == *" --unshare-user "*" --disable-userns "* ]] || exit 11
[ -z "$(check_userns 2>&1)" ] || exit 12
kb=$(awk "/^MemTotal:/ { print \$2 }" /proc/meminfo)
[[ "${TMPFS[*]}" =~ ^--size\ ([0-9]+)\ --tmpfs$ ]] || exit 17
[ "$((BASH_REMATCH[1] / 1024))" -eq "$((kb / 10))" ] || exit 18

chmod 4755 "$1/bin/bwrap"
source "$2"
[[ " ${ISOLATION[*]} " == *" --unshare-user "* ]] || exit 13
[[ " ${ISOLATION[*]} " != *" --disable-userns "* ]] || exit 14
[ "${TMPFS[*]}" = --tmpfs ] || exit 19
clone=$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || true)
if [ "$clone" = 0 ]; then
	[ -z "$(check_userns 2>&1)" ] || exit 15
else
	[ -n "$(check_userns 2>&1)" ] || exit 16
fi
' _ "$TMP/userns" "$SPI_LIB"; then
	ok "--disable-userns and the size of each tmpfs depend on a setuid bwrap"
else
	fail "flags for setuid and other bwrap (exit $?)"
fi

# Test: each bwrap starts with an empty environment and an empty, read-only
# root, git_sandbox keeps the variables of its caller, and only the sandbox of
# Pi has limits.  A stub in place of bwrap records what it gets.
make_home "$TMP/m4"
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME/.pi/agent" "$1/bin" "$1/work"
make_stub "$1/bin/bwrap" <<"STUB"
/usr/bin/env >"$0.env"
printf "%s\n" "$@" >"$0.args"
echo "$(cat /proc/self/oom_score_adj) $(nice) $(ulimit -Su) $(ulimit -Hu) $(nproc)" >"$0.limits"
STUB
export PATH="$1/bin:$PATH" OPENROUTER_API_KEY=sk-or-HOST-ENV
source "$2"

# Fails when the stub did not run since the last call.
check_env() {
	[ -s "$1/bin/bwrap.env" ] || return 1
	! grep -q sk-or-HOST-ENV "$1/bin/bwrap.env" "$1/bin/bwrap.args" || return 1
	rm "$1/bin/bwrap.env"
}
# Nothing is mounted on the root, which becomes read-only after the last mount.
check_root() {
	local a mount="--(ro-bind|bind|tmpfs|dir|symlink|dev|proc)"
	a=$(tr "\n" " " <"$1/bin/bwrap.args")
	[[ $a != *"bind / / "* && $a == *" --remount-ro / "* ]] || return 1
	[[ ! ${a##* --remount-ro / } =~ $mount ]]
}

git_sandbox / --setenv GIT_INDEX_FILE /none -- status
check_env "$1" || exit 11
check_root "$1" || exit 15
[ "$(cat "$1/bin/bwrap.limits")" = "$(cat /proc/self/oom_score_adj) $(nice) $(ulimit -Su) $(ulimit -Hu) $(nproc)" ] || exit 18
clear=$(grep -nx -- --clearenv "$1/bin/bwrap.args" | cut -d: -f1)
index=$(grep -nx GIT_INDEX_FILE "$1/bin/bwrap.args" | cut -d: -f1)
[ "$clear" -lt "$index" ] || exit 12

read_clone_git /none show-ref
check_env "$1" || exit 13

git init -q "$1/work"
(cd "$1/work" && "$3" 2>/dev/null)
check_env "$1" || exit 14
check_root "$1" || exit 16

read -r oom nice soft hard cpus <"$1/bin/bwrap.limits"
expected=$(($(nice) + 10))
[ "$oom" -eq 1000 ] && [ "$nice" -eq "$((expected < 19 ? expected : 19))" ] || exit 19
[ "$soft" -le 16384 ] && [ "$hard" -le 16384 ] || exit 20
expected=$(($(nproc) * 75 / 100))
[ "$cpus" -eq "$((expected > 0 ? expected : 1))" ] || exit 22
for c in 0:0 0-1:0 0-2:0,1 0-7:0,1,2,3,4,5 1,3,8-9:1,3,8 4-5,10-11:4,5,10; do
	[ "$(first_cpus "${c%:*}")" = "${c#*:}" ] || { echo "$c" >&2; exit 23; }
done
# This bwrap is not setuid: each tmpfs has a size
sizes=$(grep -cx -- --size "$1/bin/bwrap.args")
[ "$sizes" -ge 5 ] && [ "$sizes" -eq "$(grep -cx -- --tmpfs "$1/bin/bwrap.args")" ] || exit 21

# A directory, a symlink, and an entry that does not exist
mkdir "$1/dir"
ln -s dir "$1/link"
SYSTEM_DIRS=("${1#/}/dir" "${1#/}/link" "${1#/}/none") args=()
mount_base
[[ ${args[*]} == "--ro-bind $1/dir $1/dir --symlink dir $1/link --dev /dev "* ]] || exit 17
' _ "$TMP/m4" "$SPI_LIB" "$SPI"; then
	ok "bwrap starts with an empty environment and root, and with limits for Pi"
else
	fail "environment, root or limits of bwrap (exit $?)"
fi

# Test: the cgroup limits, with stubs of systemd-run and bwrap, and a file in
# place of the list of controllers
make_home "$TMP/scope"
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME/.pi/agent" "$1/bin"
make_stub "$1/bin/bwrap" <<"STUB"
touch "$0.ran"
STUB
make_stub "$1/bin/systemd-run" <<"STUB"
[ "$*" != --help ] || { cat "$0.help"; exit; }
[ ! -e "$0.fail" ] || exit 1
echo "$*" >"$0.args"
echo "$XDG_RUNTIME_DIR" >"$0.runtime"
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
STUB
export PATH="$1/bin:$PATH" OPENROUTER_API_KEY=sk-or-HOST-ENV XDG_RUNTIME_DIR=/runtime
git init -q "$1/work"
source "$2"
CGROUP_CONTROLLERS="$1/controllers"
run="$1/bin/systemd-run"
echo "--user --scope" >"$run.help"

# Succeeds when Pi starts
starts() {
	rm -f "$1/bin/bwrap.ran" "$run.args"
	(cd "$1/work" && sandbox 2>"$1/err") && [ -e "$1/bin/bwrap.ran" ]
}

# Without the two controllers: no limits, and no message
for c in "" "cpu memory" "pids" "memory.x pids"; do
	[ -z "$c" ] || echo "$c" >"$CGROUP_CONTROLLERS"
	starts "$1" || exit 11
	[ ! -e "$run.args" ] && ! grep -v "bwrap is setuid" "$1/err" || exit 12
done

echo "memory pids" >"$CGROUP_CONTROLLERS"
limits="--user --scope --quiet --collect --unit spi-$$ -p MemoryMax=50% -p TasksMax=1024"
starts "$1" || exit 13
[[ $(cat "$run.args") == "$limits -- env -i $1/bin/bwrap "* ]] || exit 14
[ "$(cat "$run.runtime")" = /runtime ] || exit 15

echo "--expand-environment=BOOL" >"$run.help"
starts "$1" || exit 16
[[ $(cat "$run.args") == "$limits --expand-environment=no -- env -i "* ]] || exit 17

# spi stops when systemd-run fails
touch "$run.fail"
! starts "$1" || exit 18
[ ! -e "$1/bin/bwrap.ran" ] || exit 19
' _ "$TMP/scope" "$SPI_LIB"; then
	ok "the sandbox has cgroup limits where the user has the controllers"
else
	fail "cgroup limits (exit $?)"
fi

# Test: what the sandbox gets of ~/.pi/agent, ~/.npmrc and the environment.
# A stub in place of bwrap records its arguments and copies the files that spi
# generates.
make_home "$TMP/h1"
if bash -c '
set -euo pipefail
export HOME="$1/home" TMPDIR="$1/tmp"
agent="$HOME/.pi/agent"
mkdir -p "$agent/extensions" "$1/bin" "$1/work" "$TMPDIR"
make_stub "$1/bin/bwrap" <<"STUB"
printf "%s\n" "$*" >"$0.args"
while [ $# -ge 3 ]; do
	case "$1 $3" in
		"--ro-bind "*/models.json) cp "$2" "$0.models" ;;
		"--ro-bind "*/.npmrc) cp "$2" "$0.npmrc" ;;
		"--ro-bind /run/spi/helper.mts") cp "$2" "$0.helper" ;;
		"--bind /run/spi/openrouter.sock") stat -c %a "$(dirname "$2")" >"$0.mode" ;;
	esac
	shift
done
STUB
export PATH="$1/bin:$PATH" OPENROUTER_API_KEY=sk-or-HOST-ENV EDITOR="my editor"

# Secrets, all named SECRET.  The comment is valid for Pi, not for JSON.parse.
printf "// comment\n{\"providers\":{\"other\":{\"apiKey\":\"SECRET\"}}}\n" >"$agent/models.json"
printf "SECRET\n" | tee "$agent/mcp.json" "$agent/auth.json.bak" >"$agent/.hidden"
printf "{}\n" | tee "$agent/auth.json" >"$agent/settings.json"
mkdir "$agent/settings.json.lock"
printf "//registry.npmjs.org/:_authToken=SECRET\nprefix = /opt/node\n_auth=SECRET\n" >"$HOME/.npmrc"

git init -q "$1/work"
(cd "$1/work" && "$2" 2>"$1/err")
stub="$1/bin/bwrap"

# The allowlist, and a warning for each other entry
grep -qF -- "--ro-bind $agent/settings.json $agent/settings.json " "$stub.args" || exit 11
grep -qF -- "--ro-bind $agent/extensions $agent/extensions " "$stub.args" || exit 12
for f in mcp.json auth.json.bak .hidden; do
	! grep -qF "$agent/$f" "$stub.args" || exit 13
	grep -qF "hidden from the sandbox: $agent/$f" "$1/err" || exit 14
done
! grep -qE "auth\.json |settings\.json\.lock" "$stub.args" || exit 15
[ "$(grep -c "hidden from the sandbox" "$1/err")" -eq 3 ] || exit 16

# Generated files
[ "$(cat "$stub.models")" = "{\"providers\":{\"openrouter\":{\"baseUrl\":\"http://127.0.0.1:18080/api/v1\"}}}" ] || exit 17
grep -qF "$agent/models.json is ignored" "$1/err" || exit 18
[ "$(cat "$stub.npmrc")" = "prefix = /opt/node" ] || exit 19
cmp -s "$stub.helper" "$3" || exit 20

# Only the mode of its directory protects the socket of the proxy
[ "$(cat "$stub.mode")" = 700 ] || exit 25

# Environment
grep -qF -- "--clearenv --setenv HOME $HOME " "$stub.args" || exit 21
grep -qF -- "--setenv EDITOR my editor " "$stub.args" || exit 22
grep -qF -- "--setenv OPENROUTER_API_KEY spi-proxy " "$stub.args" || exit 23

# The proxy removes its directory once bwrap has ended
for _ in {1..50}; do
	[ -n "$(ls -A "$TMPDIR")" ] || exit 0
	sleep 0.1
done
exit 24
' _ "$TMP/h1" "$SPI" "$HELPER_TS"; then
	ok "only allowlisted entries of ~/.pi/agent, no tokens, plain --setenv"
else
	fail "contents of the sandbox (exit $?)"
fi

# Test: cmd_new validation/cleanup and cmd_rm -f with chmod 500
make_home "$TMP/b4b5"
if bash -c '
set -euo pipefail
HOME="$1/home"
mkdir -p "$HOME" "$1/work/proj"
git -C "$1/work/proj" init -q
git -C "$1/work/proj" config user.name "Test"
git -C "$1/work/proj" config user.email "test@example.com"
printf "hi\n" >"$1/work/proj/file.txt"
git -C "$1/work/proj" add file.txt
git -C "$1/work/proj" commit -q -m "init"

# Reject flag-like <start>
if (cd "$1/work/proj" && HOME="$HOME" "$3" new bad --force >/dev/null 2>&1); then
	exit 11
fi

# Create valid clone
(cd "$1/work/proj" && HOME="$HOME" "$3" new dev >/dev/null)
[ -d "$1/work/proj--dev" ] || exit 12
[ -d "$1/work/proj--dev/.git" ] || exit 13
[ -z "$(ls -A "$1/work/proj--dev/.git")" ] || exit 14

# Simulate hostile chmod 500 inside clone worktree, then spi rm -f
mkdir -p "$1/work/proj--dev/locked"
printf "x\n" >"$1/work/proj--dev/locked/a"
chmod 500 "$1/work/proj--dev/locked"
(cd "$1/work/proj" && HOME="$HOME" "$3" rm -f dev >/dev/null)
[ ! -e "$1/work/proj--dev" ] || exit 15
' _ "$TMP/b4b5" "$SPI_LIB" "$SPI"; then
	ok "cmd_new validates <start> and cmd_rm -f removes chmod-500 trees"
else
	fail "cmd_new/cmd_rm check"
fi

# Test: spi new with a valid <start>, and in a project that borrows objects
make_home "$TMP/new-start"
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME"
git init -q "$1/proj"
cd "$1/proj"
git config user.name Test
git config user.email test@example.com
git commit -q --allow-empty -m first
git commit -q --allow-empty -m second

"$2" new old HEAD~1 >/dev/null
[ "$(git rev-parse spi/old)" = "$(git rev-parse HEAD~1)" ] || exit 11
! "$2" new bad nothing 2>"$1/err" || exit 12
grep -q "not a valid commit: nothing" "$1/err" || exit 13
[ ! -e "$1/proj--bad" ] || exit 14

git clone -q --shared "$1/proj" "$1/shared"
cd "$1/shared"
! "$2" new dev 2>"$1/err" || exit 15
grep -q "git repack -a -d" "$1/err" || exit 16
[ ! -e "$1/shared--dev" ] || exit 17
! git show-ref --verify --quiet refs/heads/spi/dev || exit 18

# The remedy that the error names
git repack -q -a -d
rm .git/objects/info/alternates
mv "$1/proj" "$1/gone"
"$2" new dev >/dev/null 2>&1 || exit 19
git rev-list --objects --all >/dev/null || exit 20
' _ "$TMP/new-start" "$SPI"; then
	ok "spi new starts at a given commit, and refuses a project that borrows objects"
else
	fail "spi new: <start> or borrowed objects (exit $?)"
fi

# Test: the clone b--c of the project a has the path of the clone c of a--b
make_home "$TMP/owner"
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME"
for p in a a--b; do
	git init -q "$1/$p"
	git -C "$1/$p" config user.name Test
	git -C "$1/$p" config user.email test@example.com
	git -C "$1/$p" commit -q --allow-empty -m init
done
cd "$1/a"
"$2" new b--c >/dev/null
echo work >"$1/a--b--c/work"

cd "$1/a--b"
for args in "in c" "fetch c" "fetch -f c" "rm c" "rm -f c"; do
	# shellcheck disable=SC2086
	! "$2" $args 2>"$1/err" || exit 11
	grep -qF "clone of another project, with the repository $1/a/.git" "$1/err" || exit 12
done
[ -s "$1/a--b--c/work" ] || exit 13
! "$2" rm -f none 2>"$1/err" || exit 14
grep -q "no clone in" "$1/err" || exit 15

# Its own project can remove it, also from a subdirectory
mkdir "$1/a/sub"
cd "$1/a/sub"
"$2" rm -f b--c >/dev/null || exit 16
[ ! -e "$1/a--b--c" ] || exit 17
' _ "$TMP/owner" "$SPI"; then
	ok "spi in, fetch and rm refuse the clone of another project"
else
	fail "spi in, fetch or rm: clone of another project (exit $?)"
fi

# Test: spi refuses a .git that is not a directory, and a launch in a directory
# without .git, also below the top of a work tree, before it runs Git.  The same
# for a project or a clone inside another work tree, whatever the .git of that
# one is.
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME" "$1/file/sub" "$1/link/sub" "$1/real/sub" "$1/none" "$1/bin"
git init -q --bare "$1/file/.bare"
printf "gitdir: ./.bare\n" >"$1/file/.git"
git init -q "$1/real"
ln -s ../real/.git "$1/link/.git"
for d in outer-dir outer-file outer-link; do
	git init -q "$1/$d/a/inner"
	mkdir "$1/$d/a/inner/sub" "$1/$d/clone"
	ln -s "$1/real" "$1/$d/moved"
done
mkdir "$1/outer-dir/.git"
touch "$1/outer-file/.git"
ln -s none "$1/outer-link/.git"
printf "#!/bin/bash\ntouch \"\$0.ran\"\n" | tee "$1/bin/git" >"$1/bin/bwrap"
chmod 755 "$1/bin/git" "$1/bin/bwrap"
export PATH="$1/bin:$PATH"
source "$2"

# Function $2 must stop in directory $1 with the message $3
refused() {
	! err=$(cd "$1" && "$2" 2>&1) || return 1
	[[ $err == *"$3"* ]]
}
for d in file file/sub link link/sub; do
	refused "$1/$d" project ".git is not a directory" || exit 11
done
for d in file link; do
	refused "$1/$d" sandbox ".git is not a directory" || exit 12
done
for d in none file/sub link/sub real/sub; do
	refused "$1/$d" sandbox "$1/$d has no .git: run spi at the top of a Git work tree" || exit 16
done
for d in outer-dir outer-file outer-link; do
	inside="is inside another Git work tree, $1/$d:"
	refused "$1/$d/a/inner" sandbox "$1/$d/a/inner $inside" || exit 17
	refused "$1/$d/a/inner/sub" project "$1/$d/a/inner $inside" || exit 18
	cs=$(clone_state "$1/$d/clone")
	mkdir -p "$cs/git"
	touch "$cs/clone" "$cs/origin"
	refused "$1/$d/clone" sandbox "$1/$d/clone $inside" || exit 19
	# The remedy that the header names
	(cd "$1/$d/moved" && check_not_nested "$(pwd -P)") || exit 20
done
[ ! -e "$1/bin/git.ran" ] && [ ! -e "$1/bin/bwrap.ran" ] || exit 13
check_git_dir "$1/real" || exit 14
check_git_dir "" || exit 15
' _ "$TMP/b3" "$SPI_LIB"; then
	ok "a .git that is not a directory, a launch without .git, and nested work trees are refused"
else
	fail "a .git that is not a directory, a launch without .git, or nested work trees (exit $?)"
fi

# Test: what `spi fetch` and `spi rm` find in a clone.  $1 is a new directory.
# Runs with a stub in place of bwrap, and with bwrap.
CLONE_TEST="$TMP/clone-test.sh"
cat >"$CLONE_TEST" <<'EOF'
set -euo pipefail
export HOME="$1/home" TMPDIR="$1/tmp"
spi=$3
proj="$1/proj"
clone="$1/proj--dev"
esc=$'\033'
mkdir -p "$HOME" "$TMPDIR" "$proj"
source "$2"
cgit="$(clone_state "$clone")/git"

in_clone() {
	git --git-dir="$cgit" --work-tree="$clone" "$@"
}
commit() {
	in_clone commit -q --allow-empty -m "$1"
}

cd "$proj"
git init -q
git config user.name Test
git config user.email test@example.com
# The output of git log must be clean also with this
git config color.ui always
printf 'secret*\n' >.aiignore
echo old >file
git add -A
git commit -q -m init
"$spi" new dev >/dev/null

# A new clone
[ -z "$(unfetched "$cgit")" ] || exit 11
[ -z "$(clone_status "$clone")" ] || exit 12

# A commit on the branch, with an escape sequence in its subject
commit "red ${esc}[31m é"
[ "$(unfetched "$cgit")" = "  spi/dev: not fetched" ] || exit 13
! "$spi" rm dev 2>"$1/err" || exit 14
grep -q "'spi fetch dev' brings only the branch spi/dev" "$1/err" || exit 42
out=$("$spi" fetch dev 2>"$1/err")
[[ $out == *" red [31m é"* && $out != *"$esc"* ]] || exit 15
! grep -q "the clone is on" "$1/err" || exit 16
[ "$(git rev-parse spi/dev)" = "$(in_clone rev-parse HEAD)" ] || exit 17
[ -z "$(unfetched "$cgit")" ] || exit 18
[[ $("$spi" fetch dev 2>/dev/null) == *"up to date"* ]] || exit 19

# A rewritten commit
in_clone commit -q --amend --allow-empty -m rewritten
! "$spi" fetch dev >/dev/null 2>"$1/err" || exit 20
grep -q -- "--force is for a rebase" "$1/err" || exit 21
"$spi" fetch -f dev >/dev/null 2>&1 || exit 22
[ "$(git rev-parse spi/dev)" = "$(in_clone rev-parse HEAD)" ] || exit 23

# A commit whose tree has a .git, which Git must check for also in a bundle
base=$(in_clone rev-parse HEAD)
tree=$(printf '100644 blob %s\t.git\n' "$(in_clone rev-parse HEAD:file)" | in_clone mktree)
in_clone update-ref refs/heads/spi/dev "$(in_clone commit-tree -p "$base" -m bad "$tree")"
! "$spi" fetch dev >/dev/null 2>"$1/err" || exit 39
grep -q hasDotgit "$1/err" || exit 40
[ "$(git rev-parse spi/dev)" = "$base" ] || exit 41
in_clone update-ref refs/heads/spi/dev "$base"

# A branch that the project deleted
git branch -q -D spi/dev
[ "$(unfetched "$cgit")" = "  spi/dev: 1 commit(s) on no branch of the project" ] || exit 24
"$spi" fetch dev >/dev/null 2>&1 || exit 25
[ -z "$(unfetched "$cgit")" ] || exit 26

# A detached HEAD
in_clone checkout -q --detach
commit detached
[ "$(unfetched "$cgit")" = "  HEAD: not fetched" ] || exit 27
"$spi" fetch dev >/dev/null 2>"$1/err"
grep -q "the clone is on a detached HEAD: only spi/dev is fetched" "$1/err" || exit 28
in_clone checkout -q spi/dev
[ -z "$(unfetched "$cgit")" ] || exit 29

# A stash
echo new >"$clone/file"
in_clone stash -q
[ "$(unfetched "$cgit")" = "  refs/stash: not fetched" ] || exit 30
in_clone stash drop -q

# Uncommitted changes, which the configuration of the clone tries to hide
in_clone config status.showUntrackedFiles no
in_clone config filter.hide.clean "touch '$1/filter-ran'; echo old"
echo "file filter=hide" >"$cgit/info/attributes"
echo new >"$clone/file"
touch "$clone/untracked" "$clone/secret"
cp "$cgit/config" "$1/config"
[ "$(clone_status "$clone")" = $' M file\n?? secret\n?? untracked' ] || exit 31
[ ! -e "$1/filter-ran" ] || exit 32
cmp -s "$cgit/config" "$1/config" || exit 33
! "$spi" rm dev 2>"$1/err" || exit 34
grep -q "uncommitted changes" "$1/err" || exit 35

# A nested repository, with an escape sequence in its path
mkdir -p "$clone/nested${esc}[31m/.git"
"$spi" fetch dev >/dev/null 2>"$1/err"
grep -qF "/nested[31m/.git" "$1/err" || exit 36
! grep -qF "$esc" "$1/err" || exit 37

# No bundle stays behind
[ -z "$(ls -A "$TMPDIR")" ] || exit 38
EOF

# Test: `spi ls`, and what `spi rm` does with the files.  $1 is a new directory.
# Runs with a stub in place of bwrap, and with bwrap.
LS_RM_TEST="$TMP/ls-rm-test.sh"
cat >"$LS_RM_TEST" <<'EOF'
set -euo pipefail
export HOME="$1/home" OPENROUTER_API_KEY=sk-or-HOST-ENV
unset GIT_DIR GIT_WORK_TREE
spi=$3
work="$1/work"
err="$1/err"
mkdir -p "$HOME" "$work"
source "$2"

for p in proj other; do
	git init -q "$work/$p"
	git -C "$work/$p" config user.name Test
	git -C "$work/$p" config user.email test@example.com
	echo "*.o" >"$work/$p/.gitignore"
	git -C "$work/$p" add -A
	git -C "$work/$p" commit -q -m init
done

# Succeeds when `spi ls` prints the lines $1, in any order
lists() {
	local out
	out=$("$spi" ls 2>"$err") || return 1
	[ "$(LC_ALL=C sort <<<"$out")" = "$(LC_ALL=C sort <<<"$1")" ]
}

cd "$work/other"
"$spi" new foreign >/dev/null
cd "$work/proj"
lists "" && [ ! -s "$err" ] || exit 11

for n in clean commit dirty both missing broken; do
	"$spi" new "$n" >/dev/null
done
for n in commit both; do
	git --git-dir="$(clone_state "$work/proj--$n")/git" commit -q --allow-empty -m new
done
touch "$work/proj--dirty/new" "$work/proj--both/new" "$work/proj--clean/a.o"
rm -r "$work/proj--missing"
rm "$(clone_state "$work/proj--broken")/git/HEAD"
lists "clean: no unfetched commits
commit: unfetched commits
  spi/commit: not fetched
dirty: no unfetched commits, uncommitted changes
both: unfetched commits, uncommitted changes
  spi/both: not fetched
missing (directory missing): no unfetched commits
broken: not readable" || exit 12
! grep -q "does not exist" "$err" || exit 13

# A project that moved
mv "$work/other" "$work/moved"
"$spi" ls >/dev/null 2>"$err" || exit 14
grep -qF "the project $work/other of the clone $work/other--foreign does not exist" "$err" || exit 15
(cd "$work/moved" && lists "") || exit 16
mv "$work/moved" "$work/other"
(cd "$work/other" && lists "foreign: no unfetched commits") || exit 17

# Ignored files: named, but not a reason to refuse.  10 at most.
touch "$work/proj--clean/"{b,c,d,e,f,g,h,i,j,k,l}.o
"$spi" rm clean >/dev/null 2>"$err" || exit 18
grep -qF "(12 in total" "$err" || exit 19
[ "$(grep -c '^!! .*\.o$' "$err")" -eq 10 ] || exit 20
[ ! -e "$work/proj--clean" ] || exit 21
touch "$work/proj--dirty/a.o"
! "$spi" rm dirty 2>"$err" || exit 22
grep -qx '!! a.o' "$err" && grep -qx '?? new' "$err" || exit 23
"$spi" rm missing >/dev/null 2>"$err" || exit 24
[ ! -s "$err" ] || exit 25

# When the clone cannot be deleted, its Git directory stays
cs=$(clone_state "$work/proj--dirty")
chmod 500 "$work"
! "$spi" rm -f dirty >/dev/null 2>"$err" || exit 26
chmod 700 "$work"
grep -q "then run 'spi rm --force dirty'" "$err" || exit 27
[ -d "$cs/git" ] || exit 28
"$spi" rm --force dirty >/dev/null || exit 29
[ ! -e "$cs" ] && [ ! -e "$work/proj--dirty" ] || exit 30

# `spi rm` refuses while one of two Pis runs in the clone.  This Pi waits for
# a file with the name of its argument, and leaves a session.  It is in the
# clone, because the sandbox hides the rest of $1.
clone="$work/proj--commit"
mkdir "$clone/bin"
make_stub "$clone/bin/pi" <<'FAKEPI'
# The lock is the file `clone` in the state directory
! ls -l "/proc/$$/fd" | grep -q '/clone$' || touch lock-visible
touch "$PI_CODING_AGENT_SESSION_DIR/$1.jsonl" "running-$1"
# Also ends when a defect of `spi rm` deletes the clone
while [ -e "running-$1" ] && [ ! -e "stop-$1" ]; do sleep 0.1; done
FAKEPI
export PATH="$clone/bin:$PATH"
# On each exit, so that no Pi stays behind
trap 'touch "$clone/stop-a" "$clone/stop-b" 2>/dev/null || true' EXIT
"$spi" in commit a >/dev/null 2>"$1/err-a" &
pid_a=$!
"$spi" in commit b >/dev/null 2>"$1/err-b" &
pid_b=$!
for _ in {1..100}; do
	[ ! -e "$clone/running-a" ] || [ ! -e "$clone/running-b" ] || break
	sleep 0.1
done
[ -e "$clone/running-a" ] && [ -e "$clone/running-b" ] || { cat "$1/err-a" "$1/err-b" >&2; exit 31; }
[ ! -e "$clone/lock-visible" ] || exit 32
touch "$clone/stop-a"
wait "$pid_a" || exit 33
! "$spi" rm -f commit 2>"$err" || exit 34
grep -q "Pi still runs in $clone" "$err" || exit 35
[ -e "$clone/bin/pi" ] || exit 36
touch "$clone/stop-b"
wait "$pid_b" || exit 37
# At once: spi must wait for the end of the proxy
out=$("$spi" rm -f commit 2>"$err") || exit 38
[[ $out == *"(2 moved)"* ]] || exit 39
[ ! -e "$clone" ] || exit 40
EOF

# The stub runs Git and Pi without isolation.  Where bwrap would mount a file
# over the configuration of the clone, it uses a copy of the Git directory.
mkdir "$TMP/clone-bin"
make_stub "$TMP/clone-bin/bwrap" <<'STUB'
set -euo pipefail
while [ "$1" != -- ]; do
	case "$1 ${3:-}" in
		"--setenv "*) export "$2=$3" ;;
		"--chdir "*) cd "$2" ;;
		"--ro-bind "*/.git | "--bind "*/.git) export GIT_DIR=$2 GIT_WORK_TREE=${3%/.git} ;;
		"--ro-bind-data "*/.git/config)
			copy=$(mktemp -d "$0.XXXXXX")
			cp -a "$GIT_DIR/." "$copy"
			cat <&"$2" >"$copy/config"
			export GIT_DIR=$copy
			;;
	esac
	shift
done
shift
# Pi without the script that starts the bridge: /bin/sh -c <script> spi-init <port>
[ "$1" != /bin/sh ] || shift 5
exec "$@"
STUB
make_home "$TMP/clone"
if PATH="$TMP/clone-bin:$PATH" bash "$CLONE_TEST" "$TMP/clone" "$SPI_LIB" "$SPI"; then
	ok "unfetched commits and uncommitted changes of a clone, spi fetch"
else
	fail "unfetched, clone_status or spi fetch (exit $?)"
fi
make_home "$TMP/ls-rm"
if PATH="$TMP/clone-bin:$PATH" bash "$LS_RM_TEST" "$TMP/ls-rm" "$SPI_LIB" "$SPI"; then
	ok "spi ls, spi rm: ignored files, a failed deletion, a running Pi"
else
	fail "spi ls or spi rm (exit $?)"
fi

# Test: a bridge that stops before it listens ends spi, without Pi and with an
# error, and the proxy stops too.  $1 is a new directory, and $2 is spi.
BRIDGE_TEST="$TMP/bridge-test.sh"
cat >"$BRIDGE_TEST" <<'EOF'
set -euo pipefail
export HOME="$1/home" TMPDIR="$1/tmp" OPENROUTER_API_KEY=sk-or-HOST-ENV
mkdir -p "$HOME/.pi/agent" "$TMPDIR"
git init -q "$1/work"
cd "$1/work"
mkdir bin
# In the project, because the sandbox must see them
make_stub bin/pi <<<'touch pi-ran'
make_stub bin/node <<STUB
[ "\$2" != bridge ] || exit 1
exec "$(command -v node)" "\$@"
STUB

status=0
PATH="$PWD/bin:$PATH" timeout 20 "$2" 2>"$1/err" || status=$?
[ "$status" -eq 1 ] || exit 11
grep -q "proxy bridge failed to start" "$1/err" || exit 12
[ ! -e pi-ran ] || exit 13
# The proxy removes its directory when it stops
for _ in {1..50}; do
	[ -n "$(ls -A "$TMPDIR")" ] || break
	sleep 0.1
done
[ -z "$(ls -A "$TMPDIR")" ] || exit 14
! pgrep -f "$1/tmp/" >/dev/null || exit 15
EOF

# The stub runs the script that starts the bridge without isolation: in the
# directory of the proxy in place of /run/spi, and without the autogroup, which
# would be that of the tests.  It holds FD 5, as bwrap does.
mkdir "$TMP/bridge-bin"
make_stub "$TMP/bridge-bin/bwrap" <<'STUB'
set -euo pipefail
while [ "$1" != -- ]; do
	case "$1 ${3:-}" in
		"--setenv "*) export "$2=$3" ;;
		"--ro-bind /run/spi/helper.mts") run=$(dirname "$2") ;;
	esac
	shift
done
script=${4//\/run\/spi/$run}
script=${script//\/proc\/self\/autogroup/\/none}
/bin/sh -c "$script" "${@:5}" 5>&-
STUB
make_home "$TMP/bridge"
if PATH="$TMP/bridge-bin:$PATH" bash "$BRIDGE_TEST" "$TMP/bridge" "$SPI"; then
	ok "a bridge that cannot start ends spi, without Pi, and the proxy stops"
else
	fail "bridge that cannot start (exit $?)"
fi

# Makes the project $1/proj.  Each file whose name starts with "secret", and the directory hidden, match
# its .aiignore.  Used by the tests of .aiignore, with and without bwrap.
AIIGNORE_LIB="$TMP/aiignore-lib.sh"
cat >"$AIIGNORE_LIB" <<'EOF'
add_untracked() {
	mkdir -p "$1/new" "$1/sub/new"
	echo x | tee "$1/new/ok" "$1/new/secret.u" "$1/sub/new/ok" >"$1/sub/new/secret.u"
}

make_project() {
	local p="$1/proj"
	mkdir -p "$p/hidden" "$p/sub"
	git -C "$p" init -q
	git -C "$p" config user.name Test
	git -C "$p" config user.email test@example.com
	printf 'secret*\nhidden/\n' >"$p/.aiignore"
	echo x | tee "$p/ok" "$p/secret.t" "$p/hidden/t" "$p/sub/ok" >"$p/sub/secret.t"
	git -C "$p" add -A
	git -C "$p" commit -q -m init
	add_untracked "$p"
}

# Commits a new file that .aiignore matches to the clone $1 with the Git
# directory $2, as a merge in the sandbox would.
commit_secret() {
	echo x >"$1/secret.later"
	git --git-dir="$2" --work-tree="$1" add -f "$1/secret.later"
	git --git-dir="$2" --work-tree="$1" commit -q -m later
}
EOF

# Test: the masks of .aiignore in each form of project, and the skip-worktree
# flags of a clone.  A stub in place of bwrap runs Git without isolation, and
# records the arguments for Pi.
make_home "$TMP/aiignore"
if bash -c '
set -euo pipefail
export HOME="$1/home"
mkdir -p "$HOME/.pi/agent" "$1/bin"
make_stub "$1/bin/bwrap" <<"STUB"
printf "%s\n" "$@" >"$0.args"
while [ "$1" != -- ]; do
	case "$1 ${3:-}" in
		"--setenv "*) export "$2=$3" ;;
		"--chdir "*) cd "$2" ;;
		"--bind "*/.git) export GIT_DIR=$2 GIT_WORK_TREE=${3%/.git} ;;
	esac
	shift
done
[ "$2" != git ] || exec "${@:2}"
STUB
export PATH="$1/bin:$PATH" OPENROUTER_API_KEY=sk-or-HOST-ENV
source "$2"
source "$4"
make_project "$1"
args="$1/bin/bwrap.args"

# The masked paths of directory $1 in the last launch, on one line
masks() {
	awk -v dir="$1/" '\''
		(two == "--ro-bind" && one == "/dev/null" || one == "--tmpfs") && index($0, dir) == 1 {
			print substr($0, length(dir) + 1)
		}
		{ two = one; one = $0 }
	'\'' "$args" | LC_ALL=C sort | tr "\n" " "
}
# Succeeds when path $1 is mounted read-only at the same path
mounted() {
	[[ $'\''\n'\''$(cat "$args")$'\''\n'\'' == *$'\''\n'\''"--ro-bind"$'\''\n'\''"$1"$'\''\n'\''"$1"$'\''\n'\''* ]]
}

(cd "$1/proj" && "$3" 2>/dev/null)
[ "$(masks "$1/proj")" = "hidden/t new/secret.u secret.t sub/new/secret.u sub/secret.t " ] || exit 11
mounted "$1/proj/.aiignore" || exit 12

# spi new compares the .aiignore of the project with that of the clone
cd "$1/proj"
"$3" new dev >/dev/null 2>"$1/err"
! grep -q "the .aiignore of" "$1/err" || exit 19
echo other >>.aiignore
"$3" new changed >/dev/null 2>"$1/err"
grep -q "the .aiignore of" "$1/err" || exit 20
git rm -q --cached .aiignore
git commit -q -m "no .aiignore"
"$3" new none >/dev/null 2>"$1/err"
grep -q "the .aiignore of" "$1/err" || exit 21

clone="$1/proj--dev"
cgit="$(clone_state "$clone")/git"
flagged() {
	git --git-dir="$cgit" ls-files -v | sed -n "s/^S //p" | tr "\n" " "
}
add_untracked "$clone"
"$3" in dev 2>"$1/err"
[ "$(masks "$clone")" = "hidden new/secret.u secret.t sub/new/secret.u sub/secret.t " ] || exit 22
[ "$(flagged)" = "hidden/t secret.t sub/secret.t " ] || exit 23

# A tracked file that comes later
commit_secret "$clone" "$cgit"
"$3" in dev 2>"$1/err"
[ "$(flagged)" = "hidden/t secret.later secret.t sub/secret.t " ] || exit 24
! grep -q "cannot update which" "$1/err" || exit 25

# When Git cannot set the flags, Pi starts, with a warning
touch "$cgit/index.lock"
rm "$args"
"$3" in dev 2>"$1/err"
grep -q "cannot update which" "$1/err" || exit 26
grep -qx spi-init "$args" || exit 27
rm "$cgit/index.lock"

# A merge conflict in a masked file does not stop the flags of the others
blob=$(git --git-dir="$cgit" rev-parse HEAD:ok)
printf "0 %040d\tsecret.t\n100644 $blob 2\tsecret.t\n100644 $blob 3\tsecret.t\n" 0 |
	git --git-dir="$cgit" update-index --index-info
git --git-dir="$cgit" update-index --no-skip-worktree secret.later
"$3" in dev 2>"$1/err"
[ "$(flagged)" = "hidden/t secret.later sub/secret.t " ] || exit 28
! grep -q "cannot update which" "$1/err" || exit 29

# The flags go when .aiignore no longer matches, or no longer exists
echo "secret.later" >"$clone/.aiignore"
"$3" in dev 2>/dev/null
[ "$(flagged)" = "secret.later " ] || exit 30
echo nothing >"$clone/.aiignore"
"$3" in dev 2>/dev/null
[ -z "$(masks "$clone")" ] || exit 31
[ -z "$(flagged)" ] || exit 32
git --git-dir="$cgit" update-index --skip-worktree ok
rm "$clone/.aiignore"
"$3" in dev 2>/dev/null
[ -z "$(flagged)" ] || exit 33
' _ "$TMP/aiignore" "$SPI_LIB" "$SPI" "$AIIGNORE_LIB"; then
	ok ".aiignore: masks in each form of project, flags in a clone"
else
	fail ".aiignore: masks or flags (exit $?)"
fi

# Test: an empty file hides the configuration of the project's repository, in
# the project and in a clone, and one that spi cannot hide is refused.  A stub in
# place of bwrap records the file.
make_home "$TMP/hide-config"
if bash -c '
set -euo pipefail
export HOME="$1/home" OPENROUTER_API_KEY=sk-or-HOST-ENV
mkdir -p "$HOME/.pi/agent" "$1/bin"
make_stub "$1/bin/bwrap" <<"STUB"
while [ $# -ge 3 ]; do
	case "$1 $3" in
		"--ro-bind "*/.git/config) echo "$(stat -c %F "$2") $3" >>"$0.config" ;;
	esac
	shift
done
STUB
export PATH="$1/bin:$PATH"
config="$1/proj/.git/config" record="$1/bin/bwrap.config"
git init -q "$1/proj"
cd "$1/proj"
git config user.name Test
git config user.email test@example.com
git commit -q --allow-empty -m init
"$2" new dev >/dev/null

# spi with the arguments after $1 hides the configuration
hides() {
	rm -f "$record"
	"$@" 2>/dev/null && [ "$(cat "$record")" = "regular empty file $config" ]
}
# spi with the arguments after $1 stops with the message $1
refused() {
	rm -f "$record"
	! err=$("${@:2}" 2>&1) && [[ $err == *"$config $1"* ]] && [ ! -e "$record" ]
}
hides "$2" || exit 11
hides "$2" in dev || exit 12

cp "$config" "$1/config"
git config extensions.preciousObjects true
refused "has an '\''extensions'\'' section" "$2" || exit 13
refused "has an '\''extensions'\'' section" "$2" in dev || exit 14
echo "[bad" >"$config"
! err=$("$2" 2>&1) && [[ $err == *"cannot read $config"* ]] || exit 15
ln -sf "$1/config" "$config"
refused "is not a regular file" "$2" || exit 16

# A clone does not start without the repository of its project
mv "$1/proj" "$1/moved"
cd "$1/proj--dev"
! err=$("$2" 2>&1) && [[ $err == *"repository is gone: $1/proj/.git"* ]] || exit 17
' _ "$TMP/hide-config" "$SPI"; then
	ok "the configuration of the project is hidden, one with extensions or without a project is refused"
else
	fail "configuration of the project (exit $?)"
fi

echo "== bwrap integration tests =="

# Only tells if bwrap can start here.  Without the other flags of spi, so that
# a wrong flag there makes the tests fail, not skip.
if bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-all -- /bin/true 2>/dev/null; then
	# Full bwrap integration test 1: `spi fetch` obeys neither the alternates,
	# the tags nor the fsmonitor of the clone's repository
	make_home "$TMP/bwrap-git"
	if bash -c '
	set -euo pipefail
	HOME="$1/home"
	mkdir -p "$HOME" "$1/work/proj" "$1/secret-repo"
	git -C "$1/secret-repo" init -q
	git -C "$1/secret-repo" config user.name "Test"
	git -C "$1/secret-repo" config user.email "test@example.com"
	printf "TOP_SECRET\n" >"$1/secret-repo/secret.txt"
	git -C "$1/secret-repo" add secret.txt
	git -C "$1/secret-repo" commit -q -m "secret"

	git -C "$1/work/proj" init -q
	git -C "$1/work/proj" config user.name "Test"
	git -C "$1/work/proj" config user.email "test@example.com"
	printf "hi\n" >"$1/work/proj/file.txt"
	git -C "$1/work/proj" add file.txt
	git -C "$1/work/proj" commit -q -m "init"

	(cd "$1/work/proj" && HOME="$HOME" "$3" new dev >/dev/null)
	source "$2"
	cgit="$(clone_state "$1/work/proj--dev")/git"

	# Plant tag & fsmonitor in clone repo
	git --git-dir="$cgit" tag evil-tag HEAD
	git --git-dir="$cgit" config core.fsmonitor "touch $1/fsmonitor-ran"

	(cd "$1/work/proj" && HOME="$HOME" "$3" fetch dev >/dev/null 2>&1)
	[ ! -e "$1/fsmonitor-ran" ] || exit 21
	! git -C "$1/work/proj" rev-parse --verify refs/tags/evil-tag >/dev/null 2>&1 || exit 22

	# Plant alternates + symlink ref pointing to secret-repo
	printf "%s\n" "$1/secret-repo/.git/objects" >"$cgit/objects/info/alternates"
	ln -sf "$1/secret-repo/.git/refs/heads/$(git -C "$1/secret-repo" rev-parse --abbrev-ref HEAD)" "$cgit/refs/heads/spi/dev"
	if (cd "$1/work/proj" && HOME="$HOME" "$3" fetch -f dev >/dev/null 2>&1); then
		exit 23
	fi
	' _ "$TMP/bwrap-git" "$SPI_LIB" "$SPI"; then
		ok "bwrap: spi fetch: alternates, tags and fsmonitor of the clone blocked"
	else
		fail "bwrap git integration test"
	fi

	make_home "$TMP/bwrap-clone"
	if bash "$CLONE_TEST" "$TMP/bwrap-clone" "$SPI_LIB" "$SPI"; then
		ok "bwrap: unfetched commits and uncommitted changes of a clone, spi fetch"
	else
		fail "bwrap: unfetched, clone_status or spi fetch (exit $?)"
	fi

	make_home "$TMP/bwrap-ls-rm"
	if bash "$LS_RM_TEST" "$TMP/bwrap-ls-rm" "$SPI_LIB" "$SPI"; then
		ok "bwrap: spi ls, spi rm: ignored files, a failed deletion, a running Pi"
	else
		fail "bwrap: spi ls or spi rm (exit $?)"
	fi

	# A system directory that is a symlink, and the root of git_sandbox.  /var/run
	# is such a symlink also on a host without a merged /usr.
	if bash -c '
	set -euo pipefail
	HOME="$1/home"
	mkdir -p "$HOME"
	source "$2"
	SYSTEM_DIRS+=(var/run)
	out=$(git_sandbox / -- -c "alias.t=!readlink /var/run && ls -A /var && ! touch /file 2>/dev/null" t) || exit 11
	[ "$out" = "$(readlink /var/run; echo run)" ] || exit 12
	' _ "$TMP/bwrap-root" "$SPI_LIB"; then
		ok "bwrap: a system directory that is a symlink, read-only root"
	else
		fail "bwrap: a system directory that is a symlink, or the root (exit $?)"
	fi

	# Full bwrap integration test 2: the proxy, the hidden auth.json, the
	# generated models.json, the isolated network, the fsmonitor of the
	# project, which the host must not run, exported functions, and the root
	make_home "$TMP/bwrap-sandbox"
	if bash -c '
	set -euo pipefail
	HOME="$1/home"
	WORK="$1/work"
	BIN="$WORK/bin"
	mkdir -p "$HOME/.pi/agent" "$BIN" "$WORK"
	printf "{\"openrouter\":{\"type\":\"api_key\",\"key\":\"sk-or-REAL-HOST-KEY\"}}\n" >"$HOME/.pi/agent/auth.json"
	chmod 600 "$HOME/.pi/agent/auth.json"
	printf "{}\n" | tee "$HOME/.pi/agent/mcp.json" >"$HOME/.pi/agent/settings.json"
	printf "prefix=/opt/node\n_authToken=SECRET\n" >"$HOME/.npmrc"

	git -C "$WORK" init -q
	touch "$WORK/a" "$WORK/.aiignore"
	git -C "$WORK" add a
	git -C "$WORK" config core.fsmonitor "touch $1/host-fsmonitor-ran"

	make_stub "$BIN/pi" <<'"'"'FAKEPI'"'"'
set -euo pipefail
[ ! -e "$HOME/.pi/agent/auth.json" ] || exit 31
[ "$OPENROUTER_API_KEY" = "spi-proxy" ] || exit 32
[ "$PI_OFFLINE" = "1" ] || exit 33
grep -q "http://127.0.0.1:18080/api/v1" "$HOME/.pi/agent/models.json" || exit 34
! env | grep -q "BASH_FUNC_leaked_fn" || exit 35
! env | grep -q "sk-or-REAL-HOST-KEY" || exit 36
! grep -aq "sk-or-REAL-HOST-KEY" /proc/1/environ || exit 40
[ ! -e "$HOME/.pi/agent/mcp.json" ] || exit 41
[ -r "$HOME/.pi/agent/settings.json" ] || exit 42
[ "$(cat "$HOME/.npmrc")" = "prefix=/opt/node" ] || exit 43
# Pi must be able to create its locks
mkdir "$HOME/.pi/agent/settings.json.lock" || exit 44
# The root has only the system directories, and is read-only, but not the
# mounts below it
for d in /var/log /srv /media; do
	[ ! -e "$d" ] || exit 46
done
! touch /file 2>/dev/null || exit 47
touch /tmp/file /var/tmp/file /run/file file || exit 48
{ git --version && awk "BEGIN {}" && nproc; } >/dev/null || exit 49
[ "$(cat /proc/self/oom_score_adj)" -eq 1000 ] && [ "$(nice)" -ge 10 ] && [ "$(ulimit -Hu)" -le 16384 ] || exit 50
[ ! -e /proc/self/autogroup ] || grep -q " nice 10$" /proc/self/autogroup || exit 51
nproc >cpus
# Confirm proxy bridge is reachable and enforces 403 on disallowed paths
node -e "
const http = require(\"node:http\");
const r = http.request({ host: \"127.0.0.1\", port: 18080, method: \"GET\", path: \"/api/v1/keys\" }, (res) => {
  process.exit(res.statusCode === 403 ? 0 : 37);
});
r.on(\"error\", () => process.exit(38));
r.end();
"
# The bridge must send SIGWINCH to Pi, not to another process
winch=""
trap "winch=1" WINCH
for _ in {1..50}; do
	[ -z "$winch" ] || break
	sleep 0.1
done
[ -n "$winch" ] || exit 45
FAKEPI

	leaked_fn() { echo leaked; }
	export -f leaked_fn
	(cd "$WORK" && HOME="$HOME" PATH="$BIN:$PATH" OPENROUTER_API_KEY=sk-or-REAL-HOST-KEY \
		"$2" >/dev/null 2>&1)
	[ ! -e "$1/host-fsmonitor-ran" ] || exit 39
	expected=$(($(nproc) * 75 / 100))
	[ "$(cat "$WORK/cpus")" -eq "$((expected > 0 ? expected : 1))" ] || exit 52
	' _ "$TMP/bwrap-sandbox" "$SPI"; then
		ok "bwrap: proxy/auth isolation, host fsmonitor blocked, BASH_FUNC scrubbed, root"
	else
		fail "bwrap sandbox integration test (exit $?)"
	fi

	# Full bwrap integration test 3: .aiignore in each form of project, and
	# `git add -A` in a clone
	make_home "$TMP/bwrap-aiignore"
	if bash -c '
	set -euo pipefail
	export HOME="$1/home" OPENROUTER_API_KEY=sk-or-HOST-ENV
	mkdir -p "$HOME/.pi/agent"
	source "$2"
	source "$4"
	make_project "$1"

	# On a failure, tells the last directory of run_pi and what spi wrote
	step=setup err="$1/err"
	touch "$err"
	report() {
		local rc=$?
		[ "$rc" -eq 0 ] || { echo "  exit $rc, last step: $step"; cat "$err"; } >&2
	}
	trap report EXIT

	# Runs spi in directory $1, with a Pi that executes the script $2
	run_pi() {
		step=$1
		mkdir -p "$1/bin"
		printf "set -euo pipefail\n%s\n" "$2" | make_stub "$1/bin/pi"
		(cd "$1" && PATH="$1/bin:$PATH" "$3" 2>"$err")
	}
	check_masks='\''
[ -s ok ] && [ -s new/ok ] || exit 31
for f in secret.t new/secret.u sub/secret.t sub/new/secret.u hidden/t; do
	[ ! -s "$f" ] || exit 32
done
'\''
	run_pi "$1/proj" "$check_masks" "$3"

	step="spi new"
	(cd "$1/proj" && "$3" new dev >/dev/null 2>"$err")
	clone="$1/proj--dev"
	cgit="$(clone_state "$clone")/git"
	add_untracked "$clone"
	commit_secret "$clone" "$cgit"
	run_pi "$clone" '\''
[ -s ok ] && [ -s new/ok ] || exit 36
for f in secret.t secret.later new/secret.u sub/secret.t sub/new/secret.u hidden/t; do
	[ ! -s "$f" ] || exit 37
done
git add -A || exit 38
[ "$(git diff --cached --name-only | tr "\n" " ")" = "bin/pi new/ok sub/new/ok " ] || exit 39
'\'' "$3"
	! grep -q "cannot update which" "$err" || exit 40
	' _ "$TMP/bwrap-aiignore" "$SPI_LIB" "$SPI" "$AIIGNORE_LIB"; then
		ok "bwrap: .aiignore masks, git add -A in a clone"
	else
		fail "bwrap .aiignore integration test (exit $?)"
	fi

	# Full bwrap integration test 4: Git without the configuration of the
	# project, which holds a token
	make_home "$TMP/bwrap-config"
	if bash -c '
	set -euo pipefail
	export HOME="$1/home" OPENROUTER_API_KEY=sk-or-HOST-ENV
	mkdir -p "$HOME/.pi/agent" "$1/bin"
	git init -q -b master "$1/proj"
	cd "$1/proj"
	git config user.name Test
	git config user.email test@example.com
	git remote add origin https://user:TOKEN@example.com/repo
	echo x >file
	git add file
	git commit -q -m first
	"$2" new dev >/dev/null
	git commit -q --allow-empty -m second

	# Runs spi with the arguments after $1, and a Pi that executes the script $1.
	# Pi is in the project directory, because the sandbox hides the rest of $1.
	run_pi() {
		mkdir -p "$top/bin"
		printf "set -euo pipefail\n%s\n" "$1" | make_stub "$top/bin/pi"
		PATH="$top/bin:$PATH" "${@:2}" >"$log" 2>&1 || { local rc=$?; cat "$log" >&2; return "$rc"; }
	}
	# Status 1 is "not found", and 2 is an error
	no_token='\''
no_token() {
	local rc=0
	grep -rq TOKEN "$@" || rc=$?
	[ "$rc" -eq 1 ]
}
'\''
	log="$1/log" top="$1/proj"
	run_pi "$no_token"'\''
no_token .git || exit 31
[ "$(git status --porcelain)" = "?? bin/" ] || exit 32
[ "$(git log --format=%s | tr "\n" " ")" = "second first " ] || exit 33
'\'' "$2"

	top="$1/proj--dev"
	run_pi "$no_token"'\''
no_token .git "$(git config remote.origin.url)" || exit 34
[ "$(git status --porcelain)" = "?? bin/" ] || exit 35
git commit -q --allow-empty -m third || exit 36
git fetch -q origin || exit 37
git rebase -q --empty=keep origin/master || exit 38
[ "$(git log --format=%s | tr "\n" " ")" = "third second first " ] || exit 39
'\'' "$2" in dev

	# The true configuration is not changed
	[ "$(git config remote.origin.url)" = https://user:TOKEN@example.com/repo ] || exit 40
	' _ "$TMP/bwrap-config" "$SPI"; then
		ok "bwrap: Git works without the configuration of the project, in a clone too"
	else
		fail "bwrap: Git without the configuration of the project (exit $?)"
	fi

	make_home "$TMP/bwrap-bridge"
	if bash "$BRIDGE_TEST" "$TMP/bwrap-bridge" "$SPI"; then
		ok "bwrap: a bridge that cannot start ends spi, without Pi, and the proxy stops"
	else
		fail "bwrap: bridge that cannot start (exit $?)"
	fi

	# Two sandboxes at the same time, in the projects a and b.  Nothing of the
	# first may remain after a SIGKILL, and nothing of the second after a SIGHUP, as
	# when its terminal closes.
	make_home "$TMP/bwrap-kill"
	if bash -c '
	set -euo pipefail
	export HOME="$1/home" OPENROUTER_API_KEY=sk-or-HOST-ENV
	mkdir -p "$HOME/.pi/agent"
	trap "kill -s KILL \$(jobs -p) 2>/dev/null || true" EXIT

	# Succeeds when the command after $1 does so in the next $1 seconds
	within() {
		local n=$(($1 * 10))
		shift
		until "$@"; do
			[ "$((n -= 1))" -gt 0 ] || return 1
			sleep 0.1
		done
	}
	# The arguments of bwrap, the proxy and Pi contain one of these paths
	runs() {
		pgrep -f "$dir/(tmp/)?$1/" >/dev/null
	}
	is_gone() {
		! runs "$1" && [ -z "$(ls -A "$dir/tmp/$1")" ]
	}

	dir=$1
	for n in a b; do
		mkdir -p "$dir/tmp/$n"
		git init -q "$dir/$n"
		# Pi reaches the proxy, then does not stop by itself
		make_stub "$dir/$n/pi" <<"PI"
node -e "
fetch(\"http://127.0.0.1:18080/api/v1/keys\").then((r) => process.exit(r.status === 403 ? 0 : 1));
" && touch started
sleep 60
exit
PI
		(
			cd "$dir/$n"
			TMPDIR="$dir/tmp/$n" PATH="$PWD:$PATH" exec "$2" >/dev/null 2>"$dir/$n.err"
		) &
		eval "$n=\$!"
	done
	within 15 test -e "$dir/a/started" || exit 11
	within 15 test -e "$dir/b/started" || exit 12
	runs a || exit 13

	# spi replaces itself with bwrap, which thus has its PID
	kill -s KILL "$a"
	wait "$a" 2>/dev/null || true
	within 5 is_gone a || exit 14
	runs b || exit 15
	kill -s HUP "$b"
	wait "$b" 2>/dev/null || true
	within 5 is_gone b || exit 16
	' _ "$TMP/bwrap-kill" "$SPI"; then
		ok "bwrap: two sandboxes at the same time, nothing remains after SIGKILL and SIGHUP"
	else
		fail "bwrap: two sandboxes, SIGKILL or SIGHUP (exit $?)"
		cat "$TMP/bwrap-kill/"{a,b}.err >&2 || true
	fi
else
	skip "bwrap integration tests (nested user namespaces unavailable in this environment)"
fi

printf '\nSummary: %d passed, %d failed, %d skipped\n' "$PASS" "$FAIL" "$SKIP"
[ "$FAIL" -eq 0 ]
