# dlb — Deliberate Code

LLM-based software development assistant written from scratch in Rust.

(This document is a distillation of the full brainstorm notes, without any abandoned ideas, redundancies or details which would become self-evident during development.)

The core is a state machine per session.  It holds the full content of the session and decides whose turn is next.  When a turn belongs to a non-human role, the tool builds a request specific to that role: its own system prompt, curated part of the history with each speaker marked, curated set of files and its own tools.

Roles:

- Human: interacts with Director
- Director: LLM interacting with Human, tools, Developer and Judges' reports
- Developer: LLM interacting with Director and tools
- Judge: LLM(s) from other vendors review material and report to Director

Typical lifecycle of a session:

1. Creation of a Git branch and worktree for the session, if the human asks for them.
2. Human and Director define the goal and design in an interview.
3. Developer works in a lint/compile/test feedback loop.
4. Control returns to Director for review and new instructions, as many times as needed.
5. When the goal is deemed reached, the judges critique the result against the goal.
6. The director decides which judge recommendations go back to the developer.
7. Control returns to the human when a question arises or when the work is done.
8. Session is closed and its worktree removed if possible. The branch is kept for the human to merge.

Milestones:

1. Fully functional agent comparable to Aider or Pi plus great session control.
2. Distinct director, developer and judge roles with feedback loops.
3. Daemon and web UI.
4. Multi-user web UI, Redmine API integration.

Scope of milestone 1:

- OpenRouter is the only provider for now.
- There is one model role, the director. It talks to the human and, in milestone 1, edits files itself. (Milestone 2+: human and director will decide whether to edit directly or delegate in the full lifecycle.)
- Files are sent in full. Line ranges and summaries are not built, and their columns stay NULL until it is settled how they are produced (Q7, Q14).
- The model has no structured way to request anything about files. It asks in prose, and the human uses `add`.
- `dlb --run` (section 9) is part of it, and does not wait for the TODO below.

TODO before building milestone 1:

- Gather Aider inspiration files.
- Write initial version of system prompts.
- Design structure of `metadata` of response and `edit` rows.

## Definitions

**Chain:** The history of one session: the events from its head back to the root.

**Claim:** The exclusive right of one process to run steps on a session.

**Event:** One element of history: a message, a change of file selection, an application of edits, a file change found on disk or a tool call.

**Fork:** A new branch of the history tree, starting at any event.

**Fragment:** A piece of a response, made of whole Markdown blocks, stored while the response arrives.

**Head:** The latest event of a session.

**Issue:** ID from task tracking tools like GitHub, Redmine, Jira, etc.

**Participant:** Whoever can speak in a session: System, a human or a seat.

**Pending prompt:** The human's next message, kept with the session while it is being written.

**Project:** The main Git repository of the directory where a session starts, found from the nearest `.git` at or above it. A session without one, or started in a submodule, is in stand-alone mode.

**Role:** Type of participant: system, human, director, developer or judge.

**Seat:** A director, developer or judge declared in the configuration. It is one participant whichever model answers for it: "Judge 3" stays "Judge 3".

**Session:** Unit of work, tied to a directory, with its own history, subject and state.

**Snapshot:** The content of one version of a file, kept for a time to produce diffs.

**Step:** One action on a session, with a single external effect: a model response, an application of edits or a command run.

## 1. Rust Implementation

Static executable built for `x86_64-unknown-linux-musl` target.

### House rules

- Design principles: KISS, YAGNI, DRY, Fail Fast, Postel's law
- Synchronous code only: concurrency with serialization, processes and system threads.
- No lifetimes in type definitions. Types own their data.
- No traits of our own. Implementing or deriving traits of stdlib and dependencies is fine.
- No hand-written macros. Using macros from stdlib and dependencies is fine.
- One error type: `anyhow` for real failures (enum values for failures to match on).
- Strict warnings from day one. Use Clippy `clippy::unwrap_used` and `clippy::expect_used` (except in tests). `clippy.toml` allows `unwrap` and `expect` inside `#[test]` functions and `#[cfg(test)]` modules only.  Helper functions in `tests/*.rs` return `anyhow::Result` and use `?`.
- File contents are never assumed to be valid UTF-8. A file that is not is refused without a panic.  Selected files which later become invalid UTF-8 must raise an error.
- Model the domain (messages, events, states) as enums and match without wildcards, so the compiler flags every place a new variant affects.
- For pure modules, write tests before implementations.
- No `#[allow]`, no ignored or deleted tests, no outside network access from tests.

### Dependencies

- Probable: `serde` with its derive feature, `serde_json`, `toml`, `rusqlite` (bundle form, which should include `NO_MUTEX`), `ureq` with rustls, `anyhow`, `rustyline`, `ignore` for matching the ignore files and a signal-handling crate such as `ctrlc`.
- Hashing, one of: `twox-hash` streams, `xxhash_rust` may be simpler to use, and little-known `xxh3` has run-time SIMD detection.
- Maybe: `similar` (producing diffs).
- Web UI: `password-auth` (if it adds no undesirable dependencies vs `argon2`) and `totp-rs` (without QR code feature) for TOTP.
- No Markdown crate. The CLI shows model output as raw text. The splitter is hand-written and rendering happens in the browser.

### Modes

- No argument: interactive CLI
- `--run`: stand-alone command output filter (section 9)
- `--step <id>`: do the next step of that session. Returns 0 if a step was run, 1 if the session is not `busy` and 2 on error, with the details in the store.
- `--service`: daemon launched by systemd

The interactive CLI claims one session at a time.  It runs steps in-process, one after the other, until the session is waiting for the human.  It echoes model response (thinking included, dimmed) to the terminal as it arrives unprocessed, while the step writes the fragments to the store.

### Command Sandboxing

(Milestone 2.)

- Models can only trigger commands from an exact argv whitelist. There is no arbitrary command execution and no shell string filtering.
- Each command runs via `systemd-run --user --scope -q -p CPUQuota=200% -p MemoryMax=2G -p MemorySwapMax=0 -p TasksMax=256 env -i PATH="$PATH" HOME=/tmp TERM=dumb NO_COLOR=1 bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --unshare-all --die-with-parent --new-session --chdir "$PWD" -- timeout -k 5 300 ...`
- Add workdir-specific binds, such as for OCaml `--bind "$PWD/_build" "$PWD/_build"`.
- Add project-specific variables to `env`.
- `.git` is read-only in every command: the `.git` file or directory of the working path and the `.git/` of the main repository.
- We might need to detect whether AppArmor prevents any of this on the current host.

### File Sandboxing

- One function is the only place where `dlb` opens a file of a session. It opens the file first and then asks the kernel where the open file really is, so nothing can be swapped between the check and the use:
  1. **Filter.** An absolute path, or one with a `..` component, is refused.  Matches on the internal denylist (`.git`, `.env*`, `*.pem`, `id_rsa*`), the configured `ignore` and the ignore files are refused.
  2. **Open.** The path is opened under the working path, without creating or truncating, and with `O_NONBLOCK` (constant of our own? through `OpenOptionsExt::custom_flags`) so that a FIFO cannot hang it.
  3. **Locate.** `std::fs::read_link` on `/proc/self/fd/<n>` returns the kernel's canonical path of the open file, with every symlink and dot directory resolved.
  4. **Check.** That path must be under the canonical working path. `Path::starts_with` compares whole components, so `/work/dir2` does not pass for `/work/dir`.
  5. **Inspect.** The metadata of the open file must show a regular file with a link count of 1.
  6. **Use.** The content is read or written through that same open file.
- Symbolic links are allowed as long as their target is inside the working path, which steps 3 and 4 establish.
- Hard links are refused, as a precaution: a link count above 1 means that the inode has another name somewhere on the filesystem, which no path check can see.
- Creating a file: the parent directory is verified in the same way, then the file is created with `create_new`, which never follows a symlink at the last component.
- These checks are enforced every time a file is accessed, not just when they are added to a session.

### Probable Structure

```
Cargo.toml, rust-toolchain.toml, Makefile   # check, test, build (musl), golden
PLAN.md                    # checklist the agent updates
src/
  main.rs                  # modes, exit codes
  clean.rs                 # pure: command output to clean text
  trim.rs                  # pure: clean text cut down to a budget
  run.rs                   # `--run`: runs the command
  domain.rs                # enums: Role, Kind, State, outcomes; metadata structs
  config.rs                # TOML, global + project merge, validation
  store.rs + schema.sql    # open/create, pragmas, maintenance
  session.rs               # rows, claims, head, draft
  history.rs               # chain, events, selection, snapshots
  sandbox.rs               # the single file-open function, denylist, ignore
  changes.rs               # hash comparison, diffs, `changed` rows
  splitter.rs              # pure
  blocks.rs                # pure: parse blocks from a response
  matcher.rs               # pure: match, elision, indent offset, feedback
  apply.rs                 # permission check, holds, writes, `edit` row
  prompts.rs + prompts/*.md
  request.rs               # pure builder
  openrouter.rs            # HTTP, SSE, error classification
  step.rs                  # decide, respond or apply, log
  git.rs                   # detection, worktree, branch, slug
  cli.rs, menu.rs, complete.rs
tests/
  golden/                  # request builder cases
  cases/edit/, cases/splitter/   # input and expected pairs
  sandbox.rs, store.rs, git.rs   # on temp dirs
  run.rs                   # on `sh -c` commands
  step.rs                  # against a canned SSE server on a local TcpListener
```

- Possible tools: Aider would be very involved, Pi and OpenCode might do, Claude Code still a possibility if it supports OpenRouter.
- One module per agent session.
- Tests bind a `std::net::TcpListener` to `127.0.0.1:0` to make a fake service as an override to the config's provider `base_url`.
- Pure modules first, with tests before code:
  - Scaffold
  - Command output filter
  - Domain and store
  - File sandbox
  - Splitter
  - Edit parser and matcher
  - History and changes
  - Request builder
  - OpenRouter support
  - "What comes next" decision (steps)
  - Git support
  - CLI
- One feedback gate: fmt, clippy with `-D warnings`, tests, must pass, then commit
  - Once the output filter exists, the gate runs `cargo` through the `dlb` found on the `PATH`, never the one being built, and directly when there is none.
- Human approval at module boundaries.
- Second vendor review of each module against the spec, a manual judge, tests dlb's own thesis.

### Aider Inspiration

These paths are from memory, so check them against the repository.

- **Prompt texts:**
  - `aider/coders/editblock_prompts.py`
  - `aider/coders/editblock_fenced_prompts.py`
  - `aider/coders/base_prompts.py`, which has the file-group acknowledgements.
- **Edit parsing and matching:**
  - `aider/coders/editblock_coder.py`, for parsing, whitespace tolerance, elision, "did you mean" feedback and the fix request text.
  - `aider/coders/search_replace.py`
- **Request layout:**
  - `aider/coders/chat_chunks.py`, for request ordering and cache marker placement.
  - `aider/coders/base_coder.py`, for message assembly, the reflection loop and its cap, and prefill continuation.
- **Provider handling:**
  - `aider/sendchat.py`
  - `aider/exceptions.py`, for retryable against fatal errors.
  - `aider/models.py`
  - `aider/resources/model-settings.yml`, for per-model prefill, cache and reasoning settings.
- **Tests:** `tests/basic/test_editblock.py`, whose edge cases are worth porting as your matcher test cases.

## 2. Configuration

- Primary location: `~/.dlb/config.toml` (overridden with env variable `DLB_CONFIG`)
- Project overrides: `.dlb.toml` in their roots, may override any setting, including API keys.  It is up to users not to commit these to Git.
- Read TOML using `serde`, fail on unknown settings and references to unknown aliases.

### Global

- `max_diff_kb`: max size a diff can be in a history event.
- `max_run_bytes`: max overall bytes for command output. (Default: 8000)
- `max_run_lines`: max overall line count for command output. (Default: 2000)
- `max_run_line_bytes`: max bytes per line for command output. (Default: 500)
- `ignore`: list of glob patterns to always deny, in addition to the internal list and the ignore files.
- `auto_read`: list of files to `read` automatically in new sessions.
- `auto_add`: list of files to `add` automatically in new sessions.
- `bytes_per_token`: for estimations (default: 2.5)

### Git Integration

- `[git.msg_refs]` adds session issue references (if any) to commit messages:
  - `position`: issues added `before`, `after` or `none` (the default)
  - `open`, `close`: strings to prepend/append around list
  - `prefix`, `suffix`: strings to put before/after each issue number
  - `separator`: string inserted between issue numbers

### Providers

- `[provider.<nickname>]` declares a provider like `openrouter` (the only one suppored initially) and holds its `api_key` and:
  - `base_url`
  - `cache_markers`: type of marker to use (to be determined when we implement OpenRouter)

### Models

- `[model.<alias>]` a model with our alias, i.e. `opus48max`, which seats refer to.
- Several aliases may point to the same model with different settings, no inheritance between aliases.
- `provider`: nickname of a declared provider
- `name`: path/name at the provider, i.e. `anthropic/claude-opus-4.8`
- `reasoning`: effort as one of `off`, `low`, `medium` or `high`
- `max_input`: limit in tokens
- `max_output`: limit in tokens
- `prefill`: Boolean, whether the model accepts the start of its own turn in a request, for continuation a-la Aider.

### Seats

- `[director]`, `[developer]` and `[judge.<key>]` declare seats with our nickname for it.
- `models` lists aliases in order of preference for fallback, i.e. `["opus48max", "gpt5"]`
- `label`: (optional) display name, like "Judge GPT".
- A project file can add or modify seats but not remove one.

### Retries

- `[retry]` back-off delay after temporary failures:
  - `attempts`: tries of a step before the session stalls (default 10)
  - `base_delay`: seconds before the second try, doubled for each later one (default 20)
  - `max_delay`: cap on that delay, in seconds (default 600)

## 3. Storage

- One SQLite file per Linux user, chmod 600, at `~/.dlb/store.db` (overridden with env variable `DLB_STORE`)

### Schema

~~~sql
-- Key-value store for non-configuration data
CREATE TABLE registry (
	key       TEXT NOT NULL,
	val_int   INTEGER DEFAULT NULL,
	val_txt   TEXT DEFAULT NULL,
	val_float REAL DEFAULT NULL,
	val_data  BLOB DEFAULT NULL,
	PRIMARY KEY (key),
	CHECK ((
		(val_int IS NOT NULL) +
		(val_txt IS NOT NULL) +
		(val_float IS NOT NULL) +
		(val_data IS NOT NULL)
	) <= 1)
) STRICT, WITHOUT ROWID;
INSERT INTO registry (key, val_int) VALUES ('gc_hourly_at', 0), ('gc_daily_at', 0);

-- Whoever can speak: System, the humans and the seats
CREATE TABLE participants (
	id        INTEGER PRIMARY KEY,
	pass      TEXT DEFAULT NULL,  -- Argon2id
	totp      TEXT DEFAULT NULL,  -- TOTP key
	role      TEXT NOT NULL,  -- system, human, director, developer, judge
	name      TEXT NOT NULL,
	metadata  TEXT DEFAULT NULL,  -- JSON
	UNIQUE (role, name)
) STRICT;
INSERT INTO participants VALUES (1, NULL, NULL, 'system', 'System', NULL);

-- The events of every session
CREATE TABLE history (
	id         INTEGER PRIMARY KEY,
	created_at INTEGER NOT NULL,
	parent_id  INTEGER DEFAULT NULL,  -- Previous event, NULL at the root
	kind       TEXT NOT NULL,  -- msg, add, drop, edit, changed, tool
	from_part  INTEGER DEFAULT NULL,  -- NULL for add, drop, changed
	to_part    INTEGER DEFAULT NULL,  -- NULL for add, drop, changed
	session_id INTEGER DEFAULT NULL,  -- Creator; NULL once that session is deleted
	content    TEXT DEFAULT NULL,  -- NULL only while streaming, '' when there is no text
	metadata   TEXT DEFAULT NULL,  -- JSON: LLM model, thinking, applied blocks, etc.
	FOREIGN KEY (parent_id) REFERENCES history(id),
	FOREIGN KEY (from_part) REFERENCES participants(id) ON DELETE RESTRICT,
	FOREIGN KEY (to_part) REFERENCES participants(id) ON DELETE RESTRICT,
	FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
) STRICT;

-- Rows that hang off a given row: forks, retries, /btw exchanges
CREATE INDEX history_parent ON history(parent_id);
-- The row in flight of a session
CREATE INDEX history_streaming ON history(session_id) WHERE content IS NULL;

-- File contents, kept for a time to produce diffs
CREATE TABLE snapshots (
	hash    INTEGER NOT NULL,  -- XXH3-64, as a signed integer with the same bits
	path    TEXT NOT NULL,  -- in workdir
	content BLOB NOT NULL,
	PRIMARY KEY (hash, path)
) STRICT;  -- Rows are too large for WITHOUT ROWID

-- The complete state of each file that an event touches, after that event
CREATE TABLE history_files (
	history_id  INTEGER NOT NULL,
	path        TEXT NOT NULL,  -- Relative to work_path
	hash        INTEGER DEFAULT NULL,  -- NULL: dropped or deleted, else XXH3-64
	is_editable INTEGER NOT NULL DEFAULT FALSE,
	ranges      TEXT DEFAULT NULL,  -- NULL: full, JSON: lines i.e. [[1,5],[8,11]]
	summary     TEXT DEFAULT NULL,  -- Written by a model, substitutes content
	PRIMARY KEY (history_id, path),
	FOREIGN KEY (history_id) REFERENCES history(id) ON DELETE CASCADE,
	CHECK (((ranges IS NOT NULL) + (summary IS NOT NULL)) <= 1)
) STRICT, WITHOUT ROWID;

-- The fragments of a response while it arrives
CREATE TABLE fragments (
	history_id  INTEGER NOT NULL,
	seq         INTEGER NOT NULL,  -- Computed during INSERT
	is_thinking INTEGER NOT NULL DEFAULT FALSE,
	content     TEXT NOT NULL,
	PRIMARY KEY (history_id, seq),
	FOREIGN KEY (history_id) REFERENCES history(id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

CREATE TABLE sessions (
	id           INTEGER PRIMARY KEY,
	head         INTEGER DEFAULT NULL,  -- Latest event, NULL for a new session
	owner_since  INTEGER DEFAULT NULL,  -- Claim: start time of the holder's process, NULL when free
	owner_pid    INTEGER DEFAULT NULL,  -- Claim: PID of the holder, NULL when free
	state        TEXT NOT NULL,
	-- ready,stalled,closed: awaits the human
	-- busy: the next step is not the human's, as after /send or /background
	tried_count  INTEGER DEFAULT NULL,  -- Attempts so far, NULL when no retry is under way
	tried_at     INTEGER DEFAULT NULL,  -- Time of the last attempt, NULL likewise
	is_cancelled INTEGER NOT NULL DEFAULT FALSE,
	subject      TEXT NOT NULL DEFAULT '',
	user_draft   TEXT DEFAULT NULL,  -- Pending prompt
	root_path    TEXT DEFAULT NULL,  -- Main repository, NULL in stand-alone mode
	git_branch   TEXT DEFAULT NULL,  -- Branch that dlb created, NULL otherwise
	git_base     TEXT DEFAULT NULL,  -- Worktree HEAD at creation, NULL without a dlb branch
	work_path    TEXT NOT NULL,  -- Top of the tree worked in, or the start directory outside Git
	FOREIGN KEY (head) REFERENCES history(id)
) STRICT;

CREATE TABLE session_issues (
	session_id INTEGER NOT NULL,
	issue_id   INTEGER NOT NULL,
	PRIMARY KEY (session_id, issue_id),
	FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX session_issues_issue ON session_issues(issue_id);
~~~

### Recipes

#### New DB

~~~sql
PRAGMA auto_vacuum = INCREMENTAL;  -- Must be first
PRAGMA application_id = 0x446c6243;  -- "DlbC"
PRAGMA user_version = 1;  -- Incremented at each schema change
-- Plus the "Existing DB" list.
~~~

#### Existing DB

~~~sql
PRAGMA busy_timeout = 5000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA mmap_size = 268435456;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA wal_autocheckpoint = 1000;
-- Verify application_id, user_version
PRAGMA optimize = 0x10002;
~~~

#### Maintenance

Registry keys `gc_hourly_at` and `gc_daily_at` hold timestamps of the last hourly and daily maintenance.  The daemon should check them in its loop (the pause in service is acceptable) and perform them when enough time has elapsed, updating the timestamp(s) first.  The CLI should as well, at exit time after releasing the claim.  This is so that daemon-heavy and CLI-only setups get a fair chance, but `--step` should not do this.  If both hourly and daily are due, perform the daily and reset both timestamps.

~~~sql
-- Hourly:
PRAGMA analysis_limit=1000;
PRAGMA optimize;
PRAGMA wal_checkpoint(TRUNCATE);  -- Tolerate busy

-- Daily:
WITH RECURSIVE
live(id) AS (
	SELECT head FROM sessions
	WHERE state != 'closed' AND head IS NOT NULL
	UNION
	SELECT h.parent_id FROM history h
	JOIN live ON live.id = h.id
	WHERE h.parent_id IS NOT NULL
)
DELETE FROM snapshots WHERE (hash, path) NOT IN (
	SELECT f.hash, f.path
	FROM live
	JOIN history_files f ON f.history_id = live.id
	WHERE f.hash IS NOT NULL
);
-- Stop if any step returns errors.
PRAGMA integrity_check(100);
PRAGMA foreign_key_check;
PRAGMA incremental_vacuum;
PRAGMA optimize;
PRAGMA wal_checkpoint(TRUNCATE);  -- Tolerate busy
~~~

#### Backups

- Take note of `PRAGMA encoding`, `PRAGMA journal_mode`, `PRAGMA page_count`.
- Take note of `COUNT(*)` for every table.
- `VACUUM INTO` a new database file.
- Do a `PRAGMA quick_check(10)`.
- Do a `PRAGMA foreign_key_check`.
- Confirm that row counts and other noted values carried over correctly.
- Do a full `PRAGMA integrity_check`.

## 4. Data Model

The comments of the schema say what each column holds. This section adds the behaviour that the schema cannot show.

### Participants

- Participant 1, System, speaks for the tool itself: `edit` rows and automatic requests.
- Seats come from the configuration in effect for the session (global plus project file):
  - When a session is opened, each configured seat is looked up by role and name, and the missing ones are inserted.
  - Only seats in that configuration are given turns. A seat that has left it keeps its row, so its history stays valid.
  - A turn owed to a seat that is no longer configured stalls the session for human attention: its state becomes `stalled`.
  - A renamed seat is a new participant.
- For humans, the table is the source. The `pass` and `totp` columns are for web accounts (NULL meaning no access).  Participant 2 must be created on first run with the Linux username.

### Session Claims

- At most one session per working path is claimed at a time, with the PID and start time of the holder which tells whether a holder is still running.
- The CLI takes the claim when it opens a session and releases it when it moves to another session or exits. A `--step` process holds it for the duration of its step.
- A claim left by a dead holder is taken over by the next process that opens the session.

### Steps

- The store holds all state, and processes share nothing else. Any process may die at any time, and the next one carries on from the store.
- A step reads the chain, decides what comes next, does one thing and logs the result. The CLI and the daemon call the same function.
- A response and the application of its edits are separate steps. No file changes while a response arrives, and a crash never loses a paid response.

How a response ends decides what follows:

| End of response                                              | History row                                                  | What follows                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| Successful stop reason                                       | Complete                                                     | Next step applies edits. Without blocks, state becomes `ready`. |
| Output limit, model with `prefill`                           | Continued                                                    | The same step continues the response.                        |
| Output limit, model without `prefill`                        | Incomplete                                                   | State becomes `stalled`.                                     |
| Model failure, e.g. content filter                           | Incomplete                                                   | Model is excluded, next steps use the next of the seat's `models`. With none left, state becomes `stalled`. |
| Transient failure: network, HTTP 429 or 5xx, before or during the stream | Incomplete, or none before the stream starts                 | Next step retries after a back-off delay.                    |
| Unrecoverable failure, e.g. malformed request, unknown host  | Incomplete                                                   | State becomes `stalled`.                                     |
| Cancel                                                       | Incomplete                                                   | State becomes `ready`, no retry.                             |
| Crash                                                        | Incomplete, once the next process to work on the session has stored its fragments | The next step retries.                                       |

- Only a complete response moves the head, has its edits applied and is replayed to models. An incomplete one is an orphan row (see "History"), kept for analysis: its `metadata` says why it ended, and a retry adds another response with the same parent.
- A failure before the stream starts has no row yet. One is inserted with an empty `content`, unless the failure is transient and will be retried.
- The models excluded from a session are read from the incomplete responses that hang off its chain.
- A transient failure updates `tried_count` and `tried_at`, and the step ends. Its caller runs the next step once the delay has passed (`[retry]`, section 2). When the attempts run out, the failure is treated as any other failure. Every other outcome clears the two columns.

### History

- `parent_id` points to the previous event, so the events of all sessions form one tree. The chain of a session is read from its head with a recursive query.
- Adding an event inserts a row whose parent is the current head, then moves the head to it.
- The head only moves to a complete row.
- Logging the pending prompt as the human's turn and clearing `user_draft` are one transaction.
- For a response, `metadata` holds the model, stop reason, usage and generation ID of each request made for it, the thinking, and the `dlb` version or a hash of its prompts.
- Thinking is stored once, as the JSON objects that the provider returned, for replayability (to the same seat).
- System prompts and the scripted parts of a request are not logged. Every request uses those of the running version.
- `/rollback` forks at the chosen earlier point and gives the fork a session of its own: a `sessions` row whose head is that row of its origin.

Orphan history rows:

- A row that the head never moved to, or moved back from, stays in the store, on no session's chain. Its `session_id` ties it to its session.
- The cases:
  - an incomplete response, whose `metadata` says why it ended;
  - the question and the answer of a `/btw`, which hang off the head without moving it. This one-round fork gets no `sessions` row;
  - a prompt taken back with Ctrl-C, and the response that was interrupted.

Cancellations:

- Anyone may set `sessions.is_cancelled`, which is cleared once handled.
- A step checks the flag after writing each fragment. When it is set, the step ends the response cleanly, as an incomplete one, and sets the state to `ready`.
- After Ctrl-C in the CLI on the direct answer to a human's prompt, the head also moves to the parent of that prompt, and its text returns to `user_draft`. In every other case the head stays, so the applied edits of earlier responses remain on the chain.
- Ctrl-C during a back-off wait, when no step is running, gives up the retry: the two retry columns are cleared, and the state and the head change as above.

### Fragments

Root-level Markdown blocks.  Each fragment stands alone so UIs can render them without backtracking.

- When the stream of a response starts, its history row is inserted with a NULL `content`.
- Fragments are not trimmed, so the response content is the exact concatenation of its non-thinking fragments.
- When the stream ends, however it ends, one transaction stores the non-thinking response `content` and the accumulated thinking objects in `metadata`, and deletes the fragments. For a complete response, the same transaction moves the head.
- A continued response is still one row and one step:
  - Its parts are appended to the fragments of the same row.
  - The end of a part that is not yet a whole fragment stays in memory and is joined to the next part.
  - Accepted: a crash in the middle of the chain restarts the response from its beginning.

Splitter:

- The splitter applies to thinking and to the response, resetting between the two.
  1. **Fences.** A line whose first non-space characters are three or more backticks or tildes opens a fence. A line with the same character, at least as many of them and nothing else closes it. Nothing is cut inside a fence. Indentation is ignored, so fences inside list items are tracked.
  2. **Cuts.** Outside a fence, a blank line is a cut only if the next non-blank line starts at column 0. Indented content therefore stays with its list item or paragraph.
  3. **End of stream.** The remainder is the last fragment.
- A fragment is written when the first character of the next block arrives.
- A search/replace block needs no rule of its own: the block is inside a fence, and its path line sits directly above the fence.

### File Edits

- An application of edits is an `edit` row, addressed to the participant that wrote them. Its `metadata` lists the blocks that applied, the blocks that failed and the blocks that were held.
- Its `content` is empty when every block applied. When some failed, it is the automatic request for fixes, a-la Aider. (Max 3 attempts, then stall.)
- Permission is checked before matching: when any block of a response may not be applied, none is, and the whole response is held (see "Held Blocks").
- The blocks themselves stay in the `content` of the response, and they are replayed to their author as written.
- A complete response with blocks at the head is applied by the next step. After a crash in the middle of an application, the files already written no longer have their known hashes, so the response is held (see "Held Blocks") and no block is applied twice.
- Nothing on disk is ever reverted, whether by a rollback or by Ctrl-C.

### Held Blocks

A response is applied as a whole or not at all. Every block is therefore checked before any file is written.

- A block may not be applied when its file is:
  - in the context as read-only;
  - in the context as editable, but changed on disk since its last known hash;
  - on disk but not in the context;
  - on disk but forbidden by file sandboxing rules.
- A changed file was edited by someone else since the request, or written by an application of these same blocks that a crash interrupted. The note names both causes.
- The response is held by an `edit` row with no `history_files` rows, and the state becomes `stalled`:
  - Its `metadata` lists every block as held, with the reason for each one that offends.
  - Its `content` is a note from System, which says that no block was applied and why. It is shown to the human and replayed to the model in later requests. No request is sent automatically.
- The blocks stay held as long as only `add` and `drop` rows follow that `edit` row on the chain.
- To fix the hold, the human removes every cause, then uses `apply`:
  - `add` clears a file that is read-only or not selected.
  - A forbidden path is cleared only by a change to the configuration or to an ignore file.
  - A changed file is cleared only by restoring its known content. Otherwise a prompt gives up the hold, and the change reaches the model as a `changed` row.
- `apply` checks every block again, from the stored response:
  - It is refused when the session holds no blocks.
  - While any block still offends, nothing is applied: a new `edit` row holds the blocks with an up-to-date note, and the session stays `stalled`.
  - Otherwise the blocks go through an ordinary application of edits. When every block applied, the session becomes `ready`. When some failed, the automatic request for fixes is logged, and the round with the model runs in the foreground.
- `send`/`background` with a prompt gives up the hold, permitted blocks included. The note told the model what became of its edits.

### File Selection

- `/add` and `/read` both write an `add` row. They differ only in the `is_editable` of its `history_files` rows, and a change of mode is recorded the same way.
- A selection which would make the current context exceed 80% of the smallest configured model's `max_input` is rejected.
- Every event that touches files has one `history_files` row per file, which holds the complete state of that file after the event. These events are the selection, `edit` and `changed` rows.
- The current selection and the last known state of each file come from the latest `history_files` row of each path along the chain. Rolling back therefore reinstates the files dropped since.
- `/clear` carries the selection to the new session by writing it as a single `add`.
- A request always carries the _current_ content of each file, and the prompts say so.
- A snapshot is written, if missing, when a `history_files` row records a hash.

### File Changes

- dlb notices when the hash of a file differs from the last one known along the chain. It checks before it builds a request, and in `/send` before it logs the prompt.
- Each detected change is logged as a `changed` row.
- The `content` of a `changed` row is the diff from the last known version to the current one, as text. Replaying the log then needs neither the files nor the snapshots.  When a diff can't be produced, a plain note that the file changed is included instead.
- The diffs show how others than the model brought a file to its current content, so the model does not mistake that work for something that was always in the file.
- A change invalidates the line ranges or the summary of its file, which is sent in full until they are produced again. Producing them is recorded as a new event for that file.
- A `changed` row is shown to every seat, since all seats share one file selection, falling back to a plain note when a diff can't be produced or would exceed the size cap.
- An `edit` row records the new hashes itself, so the edits of a model are never reported as changes.
- A fork knows the files as they were at its fork point. Its first request thus reports what has changed on disk since.

## 5. Context Layout

A request is built by a pure function of the chain, the seat, the model settings and the file contents, tested with golden files. It does no I/O: the step logs the `changed` rows and reads the files first. The layout of a request:

1. The system prompt, which holds no files.
2. Scripted example exchanges that show well-formed edits.
3. Cache-control marker (if enabled for current model).
4. The file tree for discovery with agent acknowledgement (not in milestone 1).
5. Read-only group of files.
6. Cache-control marker.
7. The history that the seat sees (the whole chain in milestone 1), except the last prompt.
8. Cache-control marker.
9. Editable group of files.
10. The last prompt.
11. A closing reminder of the edit format rules, if edit blocks are expected.

### Groups of Files

One `user` turn that holds all its files, followed by a scripted `assistant` acknowledgement:
- file tree: "Ok, I won't try to edit those files without asking first."
- read-only files: "Ok, I will use these files as references."
- editable files: "Ok, any changes I propose will be to those files or new files, in search/replace format."

Within a group, the files are ordered by their latest row in the chain, so the last one touched comes last. `changed` rows stay in the history, at their position in the chain.

### Change Diffs

A `changed` row holds the diff when it affects less than 50% of the lines and is less than `max_diff_kb` in size, or just a plain note that the file changed otherwise.  Whole-file replacements and new file creations should never produce a diff.

### Turns

- A seat's own rows are `assistant` turns. Others are `user` turns.
- Consecutive `user` rows form one `user` message with a content part per row so cache markers can be inserted.
- `add` and `drop` rows are not rendered.
- `edit` with empty content renders as the feedback lines for its blocks, built from its `metadata`.
- `edit`/`changed` with content render as that content.
- Every `user` part that comes from a history row is wrapped in `<msg>` tags, each on a line of its own:

~~~
<msg from="Judge 3" role="judge">
...
</msg>
~~~

- `from` and `role` are the those of the row's sender, a `changed` row, having none, is labelled as System.
- `assistant` turns and scripted `user` turns (examples, file groups, closing reminder) are not labelled.
- System prompts have a section on the cast, written for its role: `<msg>` tags and roles, who reads the seat's replies, the human's ability to override others, System messages are from the tool (results of edits and detected outside file changes).

## 6. Edit Syntax

We use Aider's format with some improvements:

    path/to/file.py
    ~~~~
    <<<<<<< SEARCH
    def process(items):
        results = []
    .......
        return results
    =======
    def process(items):
        results = []
        new full body goes here
        return results
    >>>>>>> REPLACE
    ~~~~

- There can be several blocks per code fence, all operating on the selected file.
- Edits in `btw` answers are accepted.
- We output 7 repeated marker chars in examples but we accept 4..9 back. For fences, 3+ is accepted, as long as closing lines match the count of opening lines.
- The first or only part of the SEARCH lines must be an exact and unique match across the current file (tolerating mismatched trailing whitespace), empty for empty or new files;
- Elision: if there is a second part (after "......."), it must be an exact and unique match _after_ the first match's end position (again tolerant of trailing whitespace). There can only be zero or one elision per block.
- Reject REPLACE blocks containing "......." lines, reiterating to the LLM that those must be full replacements for the searched range.  It is thus accepted as impossible for our agent to edit the above example or lines near it.
- A block with an empty SEARCH on a file that does not exist creates the file without asking. The file joins the context as editable, through the `edit` row. A path that may not be accessed stalls the session instead.
- A block with an empty SEARCH on an editable file in context is a whole-file replacement.
- A block with a non-empty SEARCH on a file that does not exist is a failed block.
- Prompt the LLM that small edits more than 5 lines apart should be done with multiple blocks.
- The agent should provide feedback to the LLM about each performed edit, to help them notice oddities. i.e. "Replaced lines 34-89 (56 lines) with 61 lines." or "Replaced whole file with 13 lines."
- If we can, a syntax check after each edit could allow us to immediately reject edits which don't pass. (Not in milestone 1.)
- If direct matches can't be found, a second pass can search with indentation offset tolerance, as long as the same offset is consistent for all SEARCH lines.  In this case, REPLACE is applied with a corresponding offset.  The feedback line must then warn about the recognized and applied shift.  Do not equate tabs with N spaces: those are a mismatch.

## 7. Git

### Detection

- Without `git` on the `PATH`, every new session is stand-alone, with a warning at start-up.
- From the start directory, `dlb` walks up to the nearest `.git`:
  - A directory marks the project root, with no `git` call.
  - A file is resolved with `git`: `rev-parse --show-superproject-working-tree` names a submodule, which gives a stand-alone session. Otherwise `rev-parse --git-common-dir` gives the main repository, which is the project root.

### New Session

Creating a session asks, in order:

1. **Where to work:** in place, or in a new worktree and branch. Asked only in a project, since a stand-alone session always works in place. For `clear` and `rollback`, in place means the worktree and branch of the origin.
2. **Issues:** whitespace-separated issue numbers, optional. Pre-filled with the origin's for `clear` and `rollback`.
3. **Subject:** as in section 8.

The worktree and branch, if chosen, are created once all three are answered.

A fresh session (not from `clear` or `rollback`) that works in place in a worktree that `dlb` created takes its `git_branch` from any session, closed or not, with the same `work_path`, provided the tree is still on that branch. Otherwise `git_branch` stays NULL.

### Configuration and Ignore Files

- A session with a project reads the `.dlb.toml` at the project root only, never one in its worktree.
- Its ignore files (`.gitignore`, `.aiignore`) are read from the working path, plus the `.aiignore` at the top of the project root. A file is excluded if either source excludes it.
- A stand-alone session reads nothing above its working path: the `.dlb.toml` at its top and the ignore files at or below it.
- Any path with a `.git` component is refused on every access, reads included, so it can never join the context.

### Worktree and Branch

- Worktree: `<root>-dlb<id>`, beside the project root, where `<id>` is the session ID.
- Branch: `dlb<id>-<issue>-<slug>`, with the first issue number typed and a slug of the subject. Missing parts are left out, down to `dlb<id>`.
- Slug: the subject cut at 5 words or 24 characters, whichever comes first, as lowercase ASCII letters and digits. Any other character separates words, which are joined with `-`.
- The branch is never renamed, whatever happens to the subject or the issues.
- Creation is one transaction: the row is inserted with the launch tree as `work_path`, `git worktree add` runs, then `work_path`, `git_branch` and `git_base` are updated. A Git failure rolls it all back.
- A worktree path or a branch name that is already taken is refused: `dlb` names the leftover and creates nothing.
- For a fresh session, the worktree starts from the `HEAD` of the launch tree, with a warning if that tree is dirty, since its uncommitted changes do not follow.
- For `clear` and `rollback`, it starts from the `HEAD` of the origin's tree, and is refused while that tree is dirty, with a message that suggests a commit or a stash.

### Closing and Opening

- `close` removes the session's worktree when `dlb` created it, it is clean and no other non-closed session uses it. A dirty one is kept with a warning, a shared one with the list of those sessions.
- The branch is always kept, and `close` reminds the human of its name.
- Opening a session whose `work_path` is missing, closed or not, recreates the worktree from its `git_branch` at the same path. Without a `git_branch`, or when that fails, `dlb` refuses and names what is missing.
- A session with a `root_path` is not opened when `git` is missing: `dlb` refuses and names the session and the missing `git`.

### Commits

- `dlb` commits only on a branch that it created, when the director accepts a milestone of the work or a judging round (milestone 2).
- The director writes the commit message, and `dlb` adds the session's issue numbers to it (`[git.msg_refs]`).
- The judges diff from `git_base`.

## 8. CLI

Simple `rustyline` prompt when `dlb` is launched without arguments.  Its line history holds only the previous `run` commands of the session, so milestone 1 has none.  Completion serves the file arguments of `read`, `add` and `drop` and matches the typed term anywhere in a path: `read` and `add` complete among the files that may be accessed, `drop` among the selected ones.

### Commands

| Command               | Effect                                                            |
| --------------------- | ----------------------------------------------------------------- |
| `read <files...>`     | Adds/reclassifies whole files in the context as read-only.        |
| `add <files...>`      | Adds/reclassifies whole files in the context as editable.         |
| `drop <files...>`     | Removes files from the context.                                   |
| `tokens`              | Report tokens for each file, prompts, the history and a total.    |
| `edit`                | Opens `$EDITOR` on the pending prompt.                            |
| `send`                | Clears/sends the pending prompt and runs the round in the foreground. |
| `apply`               | Checks held blocks of a stalled session, applies them once none is held. |
| `btw`                 | Opens `$EDITOR` for a distinct one-off prompt, a one-round fork.  |
| `clear`               | Starts a fresh session with the current file selection.           |
| `continue`            | Same session menu as during start-up.                             |
| `rollback`            | Lists session history, forks a new session at the chosen point.   |
| `subject`             | Opens the subject editor.                                         |
| `issues`              | Opens the issues prompt, pre-filled with the current numbers.     |
| `exit`                | Exits. The session remains `ready` or `stalled`.                  |
| `close`               | Exits. The session becomes `closed` and its snapshots may be deleted. |
| `background`          | Exits. Clears/logs any pending prompt and the session becomes `busy`. (Milestone 2.) |
| `run <cmd>`, `!<cmd>` | Runs a command and adds a summary of its output to the session. (Milestone 2.) |
| `help`                | List available commands with one-line descriptions.               |

### Start-up

Before going to `rustyline` prompting, the CLI first presents the user with a list of non-closed sessions, sorted by project dir (fallback to work dir), current directory first (as a project or work dir of any session), and then by time of last activity.  Two extra options are offered: switch to closed sessions and create a new session.

Creating a new session asks the questions of section 7, the last of which runs `subject`.  For forks, it is pre-filled with the previous session's subject, with ` (forked)` appended.  The subject editor is a simple `rustyline` like the main CLI, but without history.

Choosing a closed session reopens it as `ready`.  A session whose claim is held by a running process is not opened, here or in `continue`: the CLI says "session X is already in use elsewhere".  If the opened session is `busy`, the user is asked whether to run the next steps or to pause to prompt.

### Sending

- `send` and `background` log the pending prompt after the head, whatever the head is. A prompt that follows an unanswered request reaches the model in the same turn.
- A blank pending prompt (empty or only whitespace) is not logged. The request that the head leaves unanswered, a human's prompt or an automatic request for fixes, is retried as it stands.
- With a blank pending prompt and no unanswered request, `send` is refused, and `background` warns that nothing will happen in the background, then exits as `exit` does.

### Interrupting

- Ctrl-C at the command prompt clears the line.
- Ctrl-C while a response arrives, thinking included, or during a back-off wait, cancels the step or the wait (section 4) and returns to the command prompt.
- The prompt is taken back only when the interrupted response is the direct answer to a human's prompt. Otherwise the head stays, as on an automatic request for fixes: a blank `send` then retries that request, and a prompt adds guidance to it.
- During a back-off wait, the CLI says what it is waiting for.

## 9. Run Output Filter

`dlb --run -- <command> [args...]` runs a command and prints its reduced output, as in the `run` command but without the benefit of a session's context.

- Unlike `run`, it is not sandboxed.
- `--` is mandatory for compatibility with future options.
- Budget is defined by the `max_run_*` settings, constants until TOML config is implemented (milestone 1).
- filtered output goes to stdout, our own errors to stderr.

### Running

- The command is executed directly, no shell.
- Stdout and stderr share one pipe, so their order is kept. Stdin is `/dev/null`.
- Set `NO_COLOR=1 TERM=dumb CARGO_TERM_COLOR=never`, unset `CLICOLOR_FORCE` and `FORCE_COLOR`.
- Accepted: nothing can be printed until the pipe closes.

### Cleaning

- Invalid UTF-8 is converted lossily.
- ANSI escape sequences are removed, then every other control character except tabs.
- Trailing whitespace is stripped, `\r` included. Of what remains of a line, only the text after its last `\r` is kept.
- Runs of blank lines are reduced to one.

### Trimming

1. Three or more consecutive identical lines become one, followed by a line of its own: `...last line repeated 123 times...` with the total count - 1 (like syslog).
2. A line over its budget loses its middle, which a marker replaces within the line: `...1234 bytes omitted...`
3. If still over the total budget, in bytes or in lines, remove the middle. The head and the tail keep half of the budget each, in whole lines, around a line of its own: `...123 lines omitted...`

### Reporting

- A status line is printed last, whether there was output or not: `...finished: exit code 101, 4.2 secs, 1000 lines (60 shown)` where "1000" is the initial raw line count and "60" is the final line count excluding our own `...` lines.
- The mode exits with the command's code, or with 128 plus the signal number when a signal killed it. Its own failures use the codes of `timeout`: 125, or 126 when the command cannot be run and 127 when it is not found.
