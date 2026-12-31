# Pi extensions

Pi with our extensions, as the tool for production work. Relevant files and locations:

- `DLB_SPECIFICATION.md`: Rust dlb, the settled design, mostly milestone 1
- `DLB_BRAINSTORM.md`: Rust dlb, all the rest
- `pi-extensions/distill/README.md`: design of pi-distill, the Pi tool and command that remove exploration from the context
- `pi-extensions/seats/README.md`: design of seats, the extension that gives a session a role with fallback models
- `pi-director.md`: spec for a Pi director that delegates steps and reviews to subagents
- `pi-reader.md`: spec for a Pi read tool replacement
- `pi-editor.md`: spec for Pi edit and write tool replacements
- `spi`: bwrap around Pi to try to make it safe, Git helper commands
- `/home/lis/.node_modules_global/lib/node_modules/@earendil-works/pi-coding-agent/`: where Pi is installed
  - `docs/`: Pi's documentation
  - `docs/virtual-models.md`: the routers that seats builds on
  - `examples/extensions/`: Pi example extensions
  - `examples/extensions/README.md`: Index with one-liners detailing the examples
  - `examples/extensions/subagent/`, `examples/extensions/jev-router.ts`: a subagent tool, a router

pi-distill and seats are complete. The other extensions are not implemented. The extensions must work with any model.

Labels:

- A decision is **settled**, **proposed** or **open**.
- A finding is **Tested**, **Read** or **Assumed**, as in pi-reader.md.

## Direction

Settled:

- Pi, wrapped by `spi`, is the daily tool. The Rust dlb is postponed, with no date.
- The goal is a daily cycle: in the afternoon the user specifies the work with the director, the run goes on unattended overnight, and the user reviews the result in the morning.
- Three pieces keep a session focused and running: pi-distill (done), fallback models (done), and subagents.
- Edits through `bash` are allowed. A script can express a transformation (one column of a table, a rename) in fewer tokens than any search and replace, and CONTRIBUTING.md allows scripts for bulk mechanical changes. What they hide from the history is recovered by the change detector.
- pi-reader is on hold, because:
  - Pruning: a model can distrust its own conclusions when what precedes them was pruned. Seen during the development of pi-distill.
  - The 4-way verdict: it was designed against whole-file inclusion, as in Aider. With `bash` and reads of lines, models find content in parts, and each verdict costs a side request.
  - A subagent is short-lived, and its copies of files end with it.
- pi-editor is on hold until "Measurement of edits through `bash`" tells what it would gain.

Proposed, dlb's design against current practice:

| dlb's design | Kept | Reason, or where |
|---|---|---|
| Edits as text blocks, and no tools in milestone 1 | No | Models are trained on loops of tool calls |
| A whitelist of argv commands | No | It removes what models do well: `grep`, `sed -n`, edits by script. `spi` puts the sandbox around the environment, not around each command |
| A state machine that exposes only the tools of the current state | No | Another set of tools reads nothing from the cache (pi-director.md, section 2). A session per role gives each role a fixed set |
| One curated file selection, shared by all seats | No | Each subagent explores from its brief |
| Checks run by the harness, not claimed by the model | Yes | pi-director.md, D4 |
| Judges of other vendors | Yes | pi-director.md, D6 |
| A commit per step, and the plan document as the durable state | Yes | pi-director.md, section 4 |
| Seats with fallback lists | Yes | "Fallback models" |
| `changed` rows | Yes | "Change detector" |
| Store, daemon, web UI, Redmine | Not planned for Pi | |

## Order of work

Settled.

| | Work | Why here |
|---|---|---|
| 1 | Subagents: pi-director.md, steps 1 to 3 of its section 8 | Delegation of the next items, and of production work |
| 2 | The change detector | Small. It makes edits through `bash` visible, to the model and to pi-distill |
| 3 | The measurement of edits through `bash`, then the decision on pi-editor | It needs sessions with real work |

Open: when steps 4 to 6 of pi-director are done.

## Next action

1. Subagents: pi-director.md, steps 1 to 3 of its section 8. First apply the rows on pi-director.md of "Changes to make to the other specs", which the user has not reviewed.

The maintainer does the checks of "spi: checks on the host and on Labs" below, which block nothing here.

Settled: TypeScript tests run with `node --test`, from `make check-pi`. A test is a `*.test.ts` file beside the file that it tests.

## Fallback models

Done: the extension `seats`. `pi-extensions/seats/README.md` has the design, the reasons and the findings. What pi-director needs from it:

- A role names its seat as `--model seat/<key>`. The default seat does not apply then.
- A run needs `retry.maxRetries` of 5 or more in Pi's settings: with fewer, it ends before the errors ban a model.
- After a filter, the run continues in the same process. With `--mode json`, the caller gets the stopped response and an `agent_end`, then the continuation and another `agent_end`, then one `agent_settled`. It must wait for `agent_settled`.
- When filters leave no model, `pi -p` exits with the code 1 and has the error on stderr. When the last response is one that Pi takes for a success (an empty response, or a filter with the `stopReason` `stop`), the code is 0: the caller must also look for `No model is left for the seat` on stderr.

To do, by the maintainer: install the extension and `seats.json` in `~/.pi/agent/`. When a real filter occurs, keep the session file: its last response must have a `rawStopReason` of the table in the README.

## Change detector

Proposed. A small extension, to be specified at step 2.

- After each `bash` call, it compares the work tree with its state before the call, and adds one line to the result, such as `[Changed: src/a.rs (+3 -1), src/b.rs (new)]`.
- The model then knows what its script changed. pi-distill gets a fact to keep when it removes the call.
- Later: the change warnings of pi-reader.md ("Changed files"), for changes made by the user or by git between prompts.

Open: how the states are compared. `git status` and `git diff --numstat` (Assumed: they work on the read-only `.git` of `spi`, with `--no-optional-locks`) miss ignored files. Hashes of the files do not.

## Measurement of edits through `bash`

Proposed. With stock Pi, Opus and Fable make about half of their edits through `bash` (PI_BRAINSTORM.md, "Editing with Python").

1. Scan the session files of real work for `bash` calls that change files.
2. Put each call in a class: append (`cat >>`), new file, replacement of a long range, replacement with a check that the text is found once, regular expression, other transformation.
3. For each class, count the calls, and how many also run a check in the same command.
4. Decide: a reduced pi-editor (elision, an append mode, the outcome of each edit), or none.

Assumed: the replacement with a check that the text is found once saves a round trip, because the same command then runs the check. No `edit` tool gains those calls.

## What the extensions share

| Piece | First written in | Then used by |
|---|---|---|
| A scan of the branch that tells what to remove, without state | pi-distill, `scan.ts` | pi-reader (pruning, `/files`, `/drop`), pi-editor (pruning) |
| A `turn_end` handler that returns `context_edit` entries | pi-distill, `index.ts` and `deliver.ts` | The same |
| The findings on `context_edit`, on the cache after an edit, and on what the providers accept | pi-distill, README.md, "What Pi allows" | pi-reader, section 6, items 3 and 6 |

Open: whether the shared code is a module that each extension imports, or whether the handlers of each extension stay separate. Pi chains the `turn_end` handlers of several extensions, so both work.

## Changes to make to the other specs

Proposed: the user has not reviewed them. Each is applied when the work on its spec starts.

| Spec | Change |
|---|---|
| pi-director.md, D2 | `delegate` and `resume` are always active, so that an ordinary session can delegate. `/director` adds `commit` and the director's rules |
| pi-director.md, D6 | Open: a judge of another vendor on the diff of a risky step, before its commit. Errors add up over the steps of an unattended run, and a late review finds them when they cost the most |
| pi-director.md, section 4, `Role` and the result | A role lists protected paths, as globs. The result names the changed files that match them. This detects a developer that edits the tests, which nothing prevents (PI_BRAINSTORM.md, "Sandboxing") |
| pi-director.md, section 4, `Role` | `model` names a seat of "Fallback models". Section 7, "Fallback models for a role", and the row "Models" of section 9 then refer to it |
| pi-director.md, section 4, the prompts | The `developer` prompt tells the subagent to distill within its loop of lint, compile and test. The director distills after each `commit` |
| pi-director.md, section 7, "Pruning what the director read" | A distillation removes what the director saw through `bash` (`git diff`). Its reads stay, for pi-reader's pruning |
| pi-director.md, section 9, the rows "Command output" and "`btw`" | pi-distill reduces command output, once a run of commands has ended. Nothing reduces it inside that run. The `bash` hook is no longer planned |
| pi-reader.md, section 5, "`read`", the limit on `bash` | The content that the model saw through `bash` leaves the context with a distillation |
| pi-reader.md, "Changed files" | It moves to the change detector |
| pi-reader.md, "Pruning", and pi-editor.md, section 1, "Rejected" | New rule, from the user: a full copy of a file prunes the earlier `edit` calls on it. The response of such a call is omitted whole when it holds nothing else, which leaves no stub: the reason given against rewriting arguments no longer holds. Open: the same for a `write` that a later full copy follows, which pi-editor.md now never prunes |
| pi-editor.md, "`edit`: the result" | A call with refused edits has `isError`, and part of it is in the file. pi-distill must then keep it: its rule for a failed `edit` reads `details.outcomes` |
| `pi-extensions/distill/README.md`, "Rejected options", the subagent for exploration | The reason holds for open exploration, where a brief cannot carry the goals. It does not hold for a step that has a brief and a check, which is what pi-director delegates |

`pi-extensions/distill/README.md`, "Rejected options", has the options that were ruled out, with their reasons: among them the subagent for exploration, and the automatic distillation.

## spi: checks on the host and on Labs

Not yet done.

- The allowlist of request headers, with the real OpenRouter: the tests use a stub.
  1. Run `spi`, and send "reply OK" to a Claude model, then to a model of another vendor. Both must answer.
  2. The activity report of OpenRouter must show both requests under Pi.
- Abort in the middle of a streamed response, with a real model. `tests/spi-test.sh` covers only an abort during the upload and one before the answer.
  1. Run `spi`, and send: "Write the numbers from 1 to 1000 in words, one per line, without tools."
  2. Press Esc after some lines. Pi must stop the response.
  3. Send "reply OK". Pi must get an answer.
- A host with a bwrap that is not setuid, a merged `/usr` and cgroup version 2: the development server "Labs" of the maintainer, after its upgrade to the versions that `spi` requires (`MIN_GIT` and those after it). Until this check passes, `spi` is verified only with a setuid bwrap: `--disable-userns`, `--size`, `--symlink` for the root, and the scope of `limit_sandbox` never ran.
  1. `make check-spi` must pass with `0 skipped`.
  2. While `spi` runs: `systemctl --user show 'spi-*.scope' -p MemoryMax -p TasksMax` must show half of the RAM and `SCOPE_TASKS`.
  3. In Pi: `!!nproc` must show 1 of the 2 processors of Labs. Then `!!timeout 20 sh -c 'for i in 1 2 3 4; do while :; do :; done & done; wait'`: the host must stay responsive, and `top` there must show the loops on one processor only (key `1`). End them with `pkill` if they continue.
  4. `cat /proc/sys/kernel/sched_autogroup_enabled`. It is 0 on this host, so the effect of the write to `/proc/self/autogroup` in `emit_init_sh` was never seen. It matters only when the value is 1.
