# pi-director (draft)

A Pi extension that lets the session's model run a plan as a *director*: it delegates each step to a subagent, reviews the result, commits it, and ends with a review by judges of other model families. It brings dlb's roles (DLB_SPECIFICATION.md, lifecycle; DLB_BRAINSTORM.md, Q16 and Q17) to Pi. It needs neither pi-reader nor pi-editor, and subagents use them when they are installed.

| Part | Status |
|---|---|
| The workflow (section 1) | Settled: it is the user's |
| Clones in `spi` (D1) | Settled and written. Not yet run under the real `bwrap` (section 5, item 8) |
| The extension (section 4) | Nothing is written. The design assumes D2 to D7, which wait for the user's verdicts, as does D8 |

Labels:

- A decision is **settled**, **proposed** or **open**.
- A finding is **Tested**, **Read** or **Assumed**, as in pi-reader.md. Pi is 1.10.0, and paths are relative to its install directory. Tests ran inside `spi`, with `openrouter/anthropic/claude-haiku-5.5`.

## 1. Goals

The aim is dlb's: the longest autonomous runs possible, with the context of every request as compact and relevant as possible, and escalation to the human whenever it is needed.

1. The session that the human starts is the director's. Short work (a bug, an idea, a brainstorm) stays an ordinary session, from start to finish. For a long project, the human brings a complete plan and the model takes the director's role.
2. The director delegates one step at a time to a *subagent*: a separate Pi session with a model and a prompt of its own. Nothing runs in parallel.
3. A developer subagent works in a feedback loop (lint, compile, test) and returns when it is done, has questions or is blocked. The director gets its last message, and nothing else of its session.
4. The director answers the questions that it can, and escalates the others to the human. It reviews work that is claimed done, and has the same subagent continue when adjustments are needed.
5. Once satisfied with a step, the director commits it, and starts a fresh subagent for the next one.
6. After the last step, two judges of other model families criticise the result. The director has developers fix what is clearly worth fixing, and brings the rest to the human.
7. The human reviews the completed plan, which may start more work.
8. The extension stays small: a few hundred lines, against the 1,258 of Pi's example.

## 2. What we know

### Pi's example extension

`examples/extensions/subagent/` (`README.md`, `index.ts`, `agents.ts`):

- Read: a subagent is a child process, `pi --mode json -p --no-session`, with `--model`, `--thinking`, `--tools` and `--append-system-prompt` (`index.ts`, `runSingleAgent`). It cannot be resumed.
- Read: the events of the child arrive as JSON lines on its stdout. The `message_end` events carry the messages, and the usage of each response (`docs/json.md`).
- Read: the calling model gets the last assistant text only, capped at 50KB.
- Read: Esc aborts the tool's `signal`, and the example then sends SIGTERM to the child.
- Read: agent definitions are Markdown files with a front matter, read with Pi's exported `parseFrontmatter` (`agents.ts`).
- Read: most of the code serves the parallel and chain modes, and the display.

### Sessions of subagents

- Tested: `--session-id <id>` works with `-p --mode json`. The first run creates the session, with a warning on stderr, and a later run with the same ID continues it.
- Tested: the options of a later run, against those of the first:

  | Later run | Effect |
  |---|---|
  | The same options | The whole context is read from the cache (11,878 tokens read, 18 written) |
  | Without `--model` and `--tools` | The session keeps its own |
  | Without `--append-system-prompt` | The appended text is lost |
  | With another `--tools` | Nothing is read from the cache |

- Tested: `--session-dir` accepts a subdirectory of the directory that `spi` gives Pi for its sessions, which is writable. Read: `--continue` and the session picker do not look into subdirectories (`findMostRecentSession` and `listSessionsFromDir` in `dist/core/session-manager.js`), so the sessions of subagents stay out of the user's way.
- Tested: a child killed with SIGTERM while its `bash` tool was running leaves a session that continues normally, from the cache.
- Tested: a child started from inside `spi` runs inside the sandbox and loads the user's extensions. Starting it takes under 2 seconds.
- Read: `pi --session <path>` opens a session file in the terminal UI. The user can read what a subagent did, or take it over.

### Tools and commands

- Read: the tool calls of one response run concurrently, unless the tool sets `executionMode: "sequential"` (`docs/extensions.md`, "Custom Tools").
- Read: a tool registered with `defaultActive: false` is not declared to the model until `pi.setActiveTools()` names it. Its `promptGuidelines` are in the system prompt only while it is active. Pi records tool changes in the session.
- Read: `pi.appendUsage({kind: "subagent", provider, model, usage, note})` adds usage to the session's totals without touching the context.
- Read: `pi.exec(command, args, {signal, timeout, cwd})` runs a command without a shell.
- Read: Pi has no option that caps the cost or the turns of a run.

### The director's cache

- Read: Pi keeps a prompt cache warm while a run is active, and for up to 30 minutes after it (`cacheWarming`, default `idle`), but only for a model that declares the lifetime of its cache (`promptCache`, `docs/models.md`).
- Tested: none of the models in `~/.pi/agent/models-store.json` declares one. Without a `modelOverrides` entry such as `"promptCache": {"short": 300}` for the director's model, its cache expires while a subagent runs for more than 5 minutes, and its next request pays for its whole context.
- Assumed: warming goes on while a tool runs, which is where the director waits.

### Git inside `spi`

- Tested: `.git` is read-only, so nothing can be committed from inside.
- Tested (git 2.39.5): the sandbox writes a repository whose `config` names a command as `core.fsmonitor`. "Runs" tells whether the host's git runs that command.

  | The sandbox writes | Command on the host | Runs |
  |---|---|---|
  | A repository in an untracked subdirectory | `git status` at the top | No |
  | | `git status` inside the subdirectory. A shell prompt that shows the Git status is enough | Yes |
  | | `git status` or `git diff` at the top, after `git add -A` there added the subdirectory as a submodule entry, with a warning. A user who stages what a session left does this | Yes |
  | A bare repository (`HEAD`, `objects/`, `refs/`, `config`) in any directory without a valid `.git` | `git status` there | Yes. With `safe.bareRepository = explicit` on the host, git refuses and runs nothing |
  | A Git directory with a hook, whose `config` also sets `core.pager` and `uploadpack.packObjectsHook` | `git fetch`, `git ls-remote` | No, and neither the hook nor the other two commands. `safe.bareRepository = explicit` does not prevent either command |
  | A directory whose `.git` is an empty directory | Any | Nothing: it is not a repository |

- Read (`git-upload-pack(1)`, "SECURITY"): fetching from an untrusted repository is the one operation that Git means to be safe.
- Assumed: inside the sandbox, a tracked file that `.aiignore` masks looks emptied or deleted to git, which `git add -A` would stage. Tested, with files emptied and deleted by hand: after `git update-index --skip-worktree` on them, `git status` stays clean and `git add -A` leaves them alone.

### Sessions of a directory that is gone

- Read: Pi lists every session of a session directory when that directory is the default one of the working directory, which is how `spi` names it. The working directory recorded in a session is not compared (`dist/core/session-manager.js`, `list`).
- Read: when that recorded directory no longer exists, Pi asks whether to continue the session in the current directory or to fork it there, at startup and on `/resume` (`dist/core/session-cwd.js`). Session files moved to the directory of another project are therefore usable there, unchanged.

## 3. Decisions

| | Status | Decision | Alternative, and why not |
|---|---|---|---|
| D1 | Settled | A director run commits in a *clone*: a copy of the project made by `spi new`, with a repository of its own that the host's git does not see | See "D1: clones" |
| D2 | Proposed | `/director` activates the tools, and the director's rules are their `promptGuidelines`. The rules are then in the system prompt while the tools are active: compaction and `/tree` cannot lose them | Tools that are always active: every session pays for them |
| D3 | Proposed | The director edits the plan document only, however small the fix | |
| D4 | Proposed | The extension runs the check, with the command that the director gives in each call. A failed check after `DONE` goes back to the director, which resumes the subagent | An automatic retry: not in the first version (section 7) |
| D5 | Proposed | A step that waits for the human stops the run | Going on with independent steps: unfinished work would stay in the tree, under the next step's diff |
| D6 | Proposed | Judges run one after the other, twice at most: a first report, and one round after the fixes, by resuming them | Stateless judges in parallel, as in dlb: resuming is cheaper, and a judge then knows what it already said |
| D7 | Proposed | Roles are files with a front matter | |
| D8 | Open | The models of the developer and of the two judges, and the default of `max_cost`: the user's choice | |

### D1: clones

`spi help` and the comments in `spi` are the reference for clones and their commands. In addition:

- In a clone, the sandbox writes freely to its repository, on the branch `spi/<name>`: commits, branches, stashes, rebases. The project gets nothing but what the user fetches into that branch.
- `spi new` sets `skip-worktree` on the tracked files that `.aiignore` masks (section 2).
- `spi rm` moves the clone's Pi sessions to the project's directory, subdirectories included (section 2).
- `git push` into a clone would run its hooks on the host, unlike `git fetch` (section 2): nothing in `spi` does it, and the user must not.
- The "Yes" rows of the table in section 2 stay possible on the host. `spi` only warns: about nested `.git`, and when `safe.bareRepository` is not `explicit`.

Rejected:

| Option | Why not |
|---|---|
| `git worktree` | Read: a work tree shares the `config` and the `hooks` of the main repository. A writable one is a writable `.git` |
| A helper outside the sandbox that commits for it | `spi` stays as the parent of `bwrap` and speaks a protocol, and the model gets no other Git write, not even to restore a file |
| A private Git directory mounted over the project's `.git` | Two Git states for one work tree |

## 4. Design

### Declarations

```ts
// The front matter of a role file. The name of a role is the name of its file.
type Role = {
  description: string; // One line, shown to the director with the role's name.
  model: string; // As for --model, thinking level included: "openrouter/openai/gpt-6.3-astra:xhigh".
  tools: string; // As for --tools.
  max_cost: number; // Cap in dollars on one run of the subagent.
};

// A shell command: the project's gate, such as "make check-pi". null for a judge.
type Check = string | null;

// The parameters of the three tools.
type Tools = {
  // Starts a fresh subagent, and returns when its run ends.
  delegate: { role: string; brief: string; check: Check };
  // Continues an earlier subagent of this session, with an answer or a critique.
  resume: { agent: number; message: string; check: Check };
  // Commits the whole work tree on the current branch.
  commit: { message: string };
};

// The last message of a subagent starts with "STATUS: DONE", "STATUS: QUESTIONS" or "STATUS: BLOCKED".
type Status = "DONE" | "QUESTIONS" | "BLOCKED";
```

- The tools are registered inactive, and with `executionMode: "sequential"`.
- One tool per action, and no optional parameter, because mixed shapes lead to invalid calls (pi-editor.md, section 2, "Arguments").
- Role files are user-level files beside the extension, read-only inside `spi`. A project brings none, because its prompts would be instructions from a repository.
- The first roles: `developer`, and one per judge, such as `judge-gpt` and `judge-gemini`. Two judges with the same prompt are two files.

### A run

One call of `delegate` or `resume`:

1. The session of the subagent is `<id>` in `<dir>`. `<dir>` is `subagents/` under the director's session directory. `<id>` is the director's session ID and a number, which is how the director knows a subagent. `delegate` counts the number from the files present, because the extension keeps no state. `resume` gets it as `agent`.
2. With a `check`, the message ends with a sentence saying that done means that this command passes.
3. The child starts in the director's working directory: `pi --mode json -p --session-dir <dir> --session-id <id> --model <model> --tools <tools> --append-system-prompt <prompt> <message>`. Every run of a subagent must get the same options, because of the cache and of the appended prompt (section 2). The child's environment has a variable that tells the extension not to register its tools there: a subagent cannot delegate.
4. The extension reads the events of the child. It keeps the last assistant text, adds up the usage, and shows one status line: the role, the turns, the cost and the latest tool call.
5. When the cost passes `max_cost`, the child is stopped as Esc stops it. Its session stays, and can be continued.
6. When the run ends, the usage is recorded with `pi.appendUsage`.
7. With a `check`, the extension runs the command (D4).
8. The tool returns the result below.

### The result of `delegate` and `resume`

In this order:

1. A line with the subagent's number, role and model, the turns and the cost of the run, and the size of the subagent's context. The size tells the director when a fresh subagent is the better choice.
2. How the run ended when it did not end normally: the cap, an abort, an error. It says that the session can be continued.
3. With a `check`: its exit code. On failure, the start and the end of its output follow, 8KB at most. Models over-report success (DLB_BRAINSTORM.md, Q16): this is the one fact about the work that costs the director no request.
4. The work tree: the summary line of `git diff --stat HEAD` and the untracked files. For a judge, a warning when the work tree changed during its run.
5. The subagent's last message, in full, capped at 50KB. A message without a status is returned as it is. The extension shows the status in its display and does not act on it.

The director keeps nothing else of a step. What it reads to review the work is its own choice, and is where its tokens go.

### Director mode

`/director` activates the three tools (D2). Nothing else changes: the model, the session and the other tools stay.

The director's rules, to be worded during development:

| Situation | The director |
|---|---|
| A step to start | Delegates it to a fresh `developer`. The brief stands alone, because the developer knows nothing of the conversation: the goal, the files and sections to read first, the constraints, what done means |
| A result with `DONE` | Reads the check's result, reads the diff, compares with the brief. Then accepts, or resumes the same subagent with a precise critique |
| A result with `QUESTIONS` or `BLOCKED` | Resumes with the answer when the plan or the conversation holds it. Otherwise ends the turn with the question for the human (D5), and resumes once it is answered |
| A step accepted | Updates the progress in the plan document, then commits. It edits no other file (D3) |
| The last step committed | Delegates to each judge (D6), with the goal, the commit that the work started from, and what to criticise |
| The reports of the judges | Has a fresh `developer` fix the findings that are clearly right, notes the rejected ones with a reason, and keeps the doubtful ones for the human. Then resumes each judge once, with what was fixed and what was rejected |
| Any other | Ends the turn only for the human: a question, or the completed plan with what was done, what was rejected and what is left open |

The plan document holds the progress and the starting commit. A director session that was compacted, or a new one, continues from it and from `git log`.

### The prompts of the roles

To be worded during development. Every prompt requires the status at the start of the last message.

| Role | The prompt must say | The last message |
|---|---|---|
| `developer` | The brief comes from a director, who only sees the last message. Work until the check passes. Stay within the brief. Do not commit, and leave Git alone. When the brief is unclear or contradicts the code, stop and ask, without guessing | The status, what changed, the checks run and their results, where the work departs from the brief, and doubts |
| Judges | Criticise the result against the goal, and change no file. On a second round: new findings only for blockers and for what changed since | Numbered findings, each with a severity (`blocker`, `major`, `minor`, `nit`), a file and lines, the claim, its evidence and a suggested fix. Then which items of the plan are covered, and a verdict |

### The `commit` tool

- It runs `git add -A` and `git commit` in the working directory, inside or outside `spi`.
- In place inside `spi`, it fails on the read-only `.git`, and says to start the run in a clone.

## 5. To verify during development

1. The tools' state after `/director`: kept when the session is resumed, and after `/tree`.
2. Guidelines that appear mid-session: that the cached prefix survives, with the director's model.
3. Cache warming while `delegate` runs, once the model declares `promptCache`: the director's first request after a 20-minute run reads from the cache.
4. A run stopped by the cap or by Esc, then `resume`: the subagent continues, and the director is told what happened.
5. Two `delegate` calls in one response run one after the other.
6. GPT and Gemini as judges: the options of a run, the status line, and the cache on `resume`.
7. A `resume` after the subagent's cache expired: its cost, against a fresh subagent with the critique.
8. A clone under the real `bwrap`: `spi in`, a commit and `git fetch origin` from inside, then `spi fetch` and `spi rm` (its `git status` runs in the sandbox). So far, clones were tested with a stand-in for `bwrap`, which cannot run inside `spi`.
9. A session moved by `spi rm`: listed in the project, and Pi's question when it is opened.

## 6. Left to write during development

- The guidelines of the director and the prompts of the roles (section 4).
- The first line of a result, and the texts for a run that was stopped.
- The descriptions of the tools and of their parameters.

## 7. Later, maybe

- Judges in parallel: they change nothing, so their calls could run concurrently.
- An automatic `resume` with the check's output when it fails after `DONE`, capped.
- Fallback models for a role, tried when a run fails on its model (dlb's seats).
- Pruning what the director read to review a step, once the step is committed (`context_edit`, as in pi-reader.md).
- Issue numbers in commit messages (DLB_SPECIFICATION.md, `[git.msg_refs]`).
- A cap on the total cost of a director session.
- Files in the first prompt of a subagent: `delegate` takes a list of paths, whole or with line ranges, and includes their content in XML mark-up or multiple content parts (if that concept is available?). The subagent then starts without a round of `read` calls.

## 8. Order of work

1. `delegate` and `resume` with one role: the child, its events, the last message, Esc, the session files. No check and no cap.
2. The result: usage and `pi.appendUsage`, the check, the work tree, the cap.
3. `/director`, the guidelines, the `developer` prompt. A first real run: one step of pi-reader.md, committed by hand.
4. The `commit` tool, in a clone.
5. The judges: their prompts, and the warning when a judge changed the work tree.
6. Display.

Testing is as in pi-reader.md, section 10: Pi nested in print mode with `-e`, and Haiku for the mechanics.

## 9. Against dlb's milestone 2

Pi with pi-reader, pi-editor and pi-director, against what DLB_SPECIFICATION.md and DLB_BRAINSTORM.md plan up to milestone 2.

| Area | Level | Pi with the three extensions |
|---|---|---|
| Roles | Covered or close | Separate, each with its own context. The developer gets a brief, the judges get the goal and the diff, the director sees only submissions |
| Restart point | Covered or close | A fresh developer for each step |
| Files and edits | Covered or close | Exploration verdicts, `offer`, `add`, `drop`, change warnings (pi-reader). Elision and feedback on edits (pi-editor) |
| Control | Covered or close | Escalation to the human, forks and rollbacks (`/tree`, `/fork`), compaction, unattended runs (tmux) |
| Git | Covered or close | Commits by the director, a branch and a clone per task (D1) |
| Workflow | Weaker | Prompted, not enforced. dlb is a state machine that exposes only the tools of the current state. Here the director can skip a review or the judges. The check run by the extension and the plan document are the only hard points |
| File selection | Weaker | Not shared. Each subagent explores anew, from the files that its brief names. More requests, similar outcome |
| Findings | Weaker | Structured by a prompt. Nothing merges duplicates or tracks their resolution |
| Sandbox | Weaker | Coarser. Inside the project, nothing is protected: tests and build files can be edited (DLB_BRAINSTORM.md, Q18). Commands have the network, and can read the API key in `~/.pi/agent/auth.json`. dlb planned a whitelist of commands without network. A key with a spending limit bounds the damage |
| Models | Weaker | No fallback models, and Pi handles a content filter badly (Makefile, "SETUP NOTES") |
| Command output | Weaker | Not reduced. `dlb --run` and a `bash` hook (DLB_WIP.md, "Pi Integration Notes") are a fourth piece |
| `btw` | Weaker | None |
| Store, daemon, web UI, Redmine (milestones 3 and 4) | Not comparable | A Redmine adapter could drive Pi through its RPC mode |

## 10. References

- `examples/extensions/subagent/`: `index.ts` (`runSingleAgent`, `getPiInvocation`), `agents.ts`.
- `docs/cli.md`: sessions, `--model`, `--tools`, `-p`. `docs/json.md`: the events.
- `docs/extensions.md`: "Custom Tools", `pi.setActiveTools`, `pi.appendUsage`, `pi.exec`, `cache_warming_decision`.
- `docs/models.md`, "Prompt Cache Lifetimes". `docs/settings.md`: `cacheWarming`.
- `spi`: the sandbox and the clones, and its TODO on OCaml.
- DLB_SPECIFICATION.md (lifecycle, sections 1 and 7) and DLB_BRAINSTORM.md (Q16, Q17, Q18): dlb.
- pi-reader.md, sections 9 and 10: the first steps to delegate, and how Pi runs nested inside `spi`.
