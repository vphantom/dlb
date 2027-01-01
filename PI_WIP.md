# Pi extensions

Pi with our extensions, as the tool for production work. Relevant files and locations:

- `DLB_SPECIFICATION.md`: Rust dlb, the settled design, mostly milestone 1
- `DLB_BRAINSTORM.md`: Rust dlb, all the rest
- `pi-extensions/distill/README.md`: design of pi-distill, the Pi tool and command that remove exploration from the context
- `pi-extensions/seats/README.md`: design of seats, the extension that gives a session a role with fallback models, and a read-only mode. Its section "Planned" is the specification of the next work: subagents
- `wip/pi-reader.md`: spec for a Pi read tool replacement, on hold
- `wip/pi-editor.md`: spec for Pi edit and write tool replacements, on hold
- `spi`: bwrap around Pi to try to make it safe, Git helper commands
- `wip/spi.md`: findings and rejected options of `spi`, and its checks that are not yet done
- `/home/lis/.node_modules_global/lib/node_modules/@earendil-works/pi-coding-agent/`: where Pi is installed
  - `docs/`: Pi's documentation
  - `docs/virtual-models.md`: the routers that seats builds on
  - `examples/extensions/`: Pi example extensions
  - `examples/extensions/README.md`: Index with one-liners detailing the examples
  - `examples/extensions/subagent/`, `examples/extensions/jev-router.ts`: a subagent tool, a router

pi-distill, and the fallback models and the read-only mode of seats, are complete. The other work is not implemented. The extensions must work with any model.

Labels:

- A decision is **settled**, **proposed** or **open**.
- A finding is **Tested**, **Read** or **Assumed**, as in pi-reader.md.

## Direction

Settled:

- Pi, wrapped by `spi`, is the daily tool. The Rust dlb is postponed, with no date.
- The goal is a daily cycle: in the afternoon the user specifies the work with the director, the run goes on unattended overnight, and the user reviews the result in the morning.
- Three pieces keep a session focused and running: pi-distill (done), fallback models (done), and subagents.
- The extension for subagents has no workflow: two tools, `delegate` and `resume`. The workflow is a prompt template ("Director workflow").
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
| A state machine that exposes only the tools of the current state | No | Another set of tools reads nothing from the cache (seats README, "Sessions of subagents"). A session per seat gives each seat a fixed set |
| One curated file selection, shared by all seats | No | Each subagent explores from its brief |
| Checks run by the harness, not claimed by the model | Not in the first version | The director runs them with `bash`. seats README, "Later, maybe", `check` |
| Judges of other vendors | Yes | "Director workflow" |
| A commit per step, and the plan document as the durable state | Yes | "Director workflow" |
| Seats with fallback lists | Yes | seats README |
| `changed` rows | Yes | "Change detector" |
| Store, daemon, web UI, Redmine | Not planned for Pi | |

## Order of work

Settled.

| | Work | Why here |
|---|---|---|
| 1 | Subagents: seats README, "Planned", all steps of its "Order of work". Then the prompt template of "Director workflow", and a first real run | Delegation of the next items, and of production work |
| 2 | The change detector and the protected paths, as one batch | Both compare files before and after a `bash` call. The first makes edits through `bash` visible, to the model and to pi-distill. The second closes a gap against dlb |
| 3 | The measurement of edits through `bash`, then the decision on pi-editor | It needs sessions with real work |

Next action: step 1 of seats README, "Planned", "Order of work". The user reviewed its decisions.

Settled: TypeScript tests run with `node --test`, from `make check-pi`. A test is a `*.test.ts` file beside the file that it tests.

To do, by the maintainer, which blocks nothing here:

- Install the extension `seats` and `seats.json` in `~/.pi/agent/`. Remove `bash-timeout.ts`, `sequential.ts` and `readonly.ts` from `~/.pi/agent/extensions/` at the same time, because `seats` replaces the same tools and has the same commands. When a real filter occurs, keep the session file: its last response must have a `rawStopReason` of the table in the README.
- Declare `promptCache` for the models of the seats (seats README, "The cache of the caller").
- The checks of spi.md.

## Director workflow

Proposed. A prompt template, `pi-prompts/director.md`, written after the tools exist. Not code: a director can skip a review or the judges, and the plan document is the only hard point.

Open: a compaction can remove the text of a template from the context. The plan document must then hold the rules, or name the template.

The sequence:

1. The human brings a complete plan, and the model of the session takes the role of the director. Short work (a bug, an idea, a brainstorm) stays an ordinary session.
2. The director delegates one step at a time to a fresh subagent with a developer seat.
3. The developer works in a feedback loop (lint, compile, test), and returns when it is done, has questions or is blocked.
4. The director answers the questions that it can, and escalates the others to the human. It reviews work that is claimed done, and resumes the same subagent when adjustments are needed.
5. Once satisfied with a step, the director updates the plan document, commits through `bash`, and distills. The run is in a clone (spi.md).
6. After the last step, two judges of other vendors criticise the result. The director has developers fix what is clearly worth fixing, and brings the rest to the human.
7. The human reviews the completed plan, which may start more work.

Decisions, all proposed:

| Decision | Alternative, and why not |
|---|---|
| The director edits the plan document only, however small the fix | |
| A step that waits for the human stops the run | Going on with independent steps: unfinished work would stay in the tree, under the diff of the next step |
| Judges run one after the other, twice at most: a first report, and one round after the fixes, by `resume` | Stateless judges in parallel, as in dlb: `resume` is cheaper, and a judge then knows what it already said |

Open: a judge of another vendor on the diff of a risky step, before its commit. Errors add up over the steps of an unattended run, and a late review finds them when they cost the most.

The rules of the director, to be worded:

| Situation | The director |
|---|---|
| A step to start | Delegates it to a fresh developer. The brief stands alone: the goal, the files and sections to read first, the constraints, what done means |
| A result with `DONE` | Runs the check of the project, reads the diff, compares with the brief. Then accepts, or resumes the same subagent with a precise critique |
| A result with `QUESTIONS` or `BLOCKED` | Resumes with the answer when the plan or the conversation holds it. Otherwise ends the turn with the question for the human, and resumes once it is answered |
| A step accepted | Updates the progress in the plan document, commits, then distills: this removes what it saw through `bash` to review the step |
| The last step committed | Delegates to each judge |
| The reports of the judges | Has a fresh developer fix the findings that are clearly right, notes the rejected ones with a reason, and keeps the doubtful ones for the human. Then resumes each judge once, with what was fixed and what was rejected |
| Any other | Ends the turn only for the human: a question, or the completed plan with what was done, what was rejected and what is left open |

The plan document holds the progress and the starting commit. A director session that was compacted, or a new one, continues from it and from `git log`.

What a brief must say, because a seat has no prompt of its own:

| Seat | The brief | The last message that it asks for |
|---|---|---|
| Developer | Work until the check passes. Stay within the brief. Distill within the loop of lint, compile and test. Do not commit | What changed, the checks run and their results, where the work departs from the brief, and doubts |
| Judge | The rules of the project, the plan and its goals, the commit that the work started from, what was delivered and what to criticise. A judge is read-only, and runs no tests. On a second round: new findings only for blockers and for what changed since | Numbered findings, each with a severity (`blocker`, `major`, `minor`, `nit`), a file and lines, the claim, its evidence and a suggested fix. Then which items of the plan are covered, and a verdict |

## Change detector and protected paths

To be specified at step 2.

Settled: both are in seats, whose `tools.ts` already defines the tools that change files. Reason: seats README, "Decisions".

Settled: at `session_start`, after the registration, seats shows a warning when `bash`, `powershell`, `edit` or `write` is not its own (Read: `sourceInfo` in `pi.getAllTools()`).

- Reason: when another extension that loads first registers the same tool, its tool replaces ours, and a safeguard in our tool stops without a message. Pi reports such a conflict only between tools registered when the extensions load, and seats registers its tools at `session_start`.
- Until then, the risk is accepted: no other extension in this repository replaces these tools.
- Limit: the check misses an extension that loads first but registers its tool later in the session.

### Change detector

Proposed.

- After each `bash` call, it compares the work tree with its state before the call, and adds one line to the result, such as `[Changed: src/a.rs (+3 -1), src/b.rs (new)]`.
- The model then knows what its script changed. pi-distill gets a fact to keep when it removes the call.
- Later: the change warnings of pi-reader.md ("Changed files"), for changes made by the user or by git between prompts.

Open: how the states are compared. `git status` and `git diff --numstat` (Assumed: they work on the read-only `.git` of `spi`, with `--no-optional-locks`) miss ignored files. Hashes of the files do not.

### Protected paths

A developer that does not write tests must not change them, which nothing in Pi prevents (PI_BRAINSTORM.md, "Sandboxing"). `bash` permits any edit, so a change can only be undone after the call.

Settled, the strategy:

1. `delegate` of seats gets `protect: string[]`, a list of globs from the caller, which can be empty. The child records it in its session, so that `resume` keeps it.
2. The section of the system prompt of the subagent names the globs, and says that these files are read-only for it and that any changes to them would be immediately reverted.
3. The child refuses an `edit` or a `write` on a file that matches, before it runs (Read: a `tool_call` handler can block, `examples/extensions/protected-paths.ts`).
4. At the start of each run, the child keeps a copy of the files that match. Git is not used. After each `bash` call, and when the run ends, the child puts them back: it restores a file that was changed or deleted, and removes a new file that matches. Nothing else of the call is undone.
5. The result of that call gets a line that names the files, and says to reach the goal without a change to read-only files, or to report `BLOCKED`.
6. The result for the caller lists the changes that were undone.

Limits: a command that continues in the background can change a file until the next check. This is not a sandbox: it stops a model that takes the short way, and not one that works against it.

Open: what the code shares with the change detector.

## Measurement of edits through `bash`

Proposed. With stock Pi, Opus and Fable make about half of their edits through `bash` (PI_BRAINSTORM.md, "Editing with Python").

1. Scan the session files of real work for `bash` calls that change files.
2. Put each call in a class: append (`cat >>`), new file, replacement of a long range, replacement with a check that the text is found once, regular expression, other transformation.
3. For each class, count the calls, and how many also run a check in the same command.
4. Decide: a reduced pi-editor (elision, an append mode, the outcome of each edit), or none.

Assumed: the replacement with a check that the text is found once saves a round trip, because the same command then runs the check. No `edit` tool gains those calls.
