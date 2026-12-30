# BRAINSTORM

Working document for the design of "dlb — Deliberate Code".

## 1. About this document

- **Status:** 2026-12-12, after round 22. The milestone 1 parts of section 5 are distilled into the specification. Some questions are still open (section 6).
- **Method:** one open question per chat. This file is updated at the end of each chat, and the chat history is then cleared.
- **Purpose:** this file is iterated on until every question is decided. Conclusions are carefully distilled into `DLB_SPECIFICATION.md`, the only guiding document for implementation, and then removed from this file to avoid redundancy.
- **Self-sufficiency:** together with `DLB_SPECIFICATION.md`, it must hold enough detail to resume the brainstorm in a new chat with no chat history.
- **Sources:** the source chats and the user's own early notes ("the early notes") are archived, and this file no longer depends on them.

Markers used below:

- **Settled:** decided by the user.
- **On the table:** proposed by the assistant in a source chat, with no verdict from the user yet.
- **Open:** needs brainstorming.

Rules that keep this document from growing too much:

- When a question is resolved, its outcome moves to section 5 and the question is removed from section 6. Rejected options are removed outright.
- Each fact has one home section. Other sections point to it and do not restate it.
- Open items are listed in section 6 only.
- No change history is kept.

## TODO

- Implement milestone 1
- Settle remaining open questions in part 5
- Q14
- Q7
- Q16
- Q17
- Q9
- Q18
- Q10
- Q19
- Distill the milestone 2 parts of 5
- Implement milestone 2

## 5. Settled

- Judges are stateless. They get the charter, the result and the files of the shared selection (section 5.13), not the chat history.
- The director does not watch the developer's inner loop, only its submissions.

### 5.3 Process model

**Claim**

- The rules that apply without a daemon are in the specification (section 4, "Session Claims").
- While a CLI holds the claim, the session is attended and the daemon stands down for it.
- From milestone 3, a browser can hold a session too (Q19).
- When a holder dies without releasing its claim:
  - If it was a step process, the daemon clears the claim. It does so when the child exits, and at start-up for holders that no longer exist.
  - If it was a CLI, the claim stays and the daemon does not take the session over. Once the next CLI has taken the claim, the human leaves with `background` to hand the session back to the daemon.

**Daemon (milestone 3 onwards)**

- There is one supervisor daemon per user. It does no session work itself.
- For each session that is unattended and not waiting for the human, it launches `/proc/self/exe --step <id>`: a fresh, short-lived process that performs the next step and exits. It never forks itself.
- Each step process has its own working directory, which suits `bwrap`.
- Concurrency between steps comes from the operating system. The daemon is single-process and single-threaded.
- Its loop is sequential: answer pending HTTP requests, handle finished children, then poll the store for sessions that are ready.
- A keep-alive connection is set aside between rounds of the loop, so serving HTTP needs no threads or coroutines.
- Children never block the loop, and the daemon knows for certain when a child has finished or crashed. The store then shows whether the step was logged or the session is unchanged.
- Failure handling:
  - Back-off after a transient failure is in the specification (section 4, "Steps"). The daemon's poll skips a session until its next attempt is due. The counters are stored with the session, so back-off survives a daemon restart.
  - A step that crashes repeatedly parks the session as `stalled`. This stops a crash loop from paying for the same request again and again.
  - The number of concurrent steps and the duration of a step are capped.
  - When a step dies without logging anything, the daemon logs the crash with the end of its stderr.
- It is an ordinary foreground process with no daemonisation code. A file lock limits it to one instance per user.
- A systemd user unit keeps it alive. Lingering must be enabled for the account so that it keeps running after logout.

**Web UI (milestone 3)**

- The same daemon serves the web UI. Its requests are short request-response exchanges.
- HTTP handlers only read and write the store. They never wait on a model.
- A prompt from the human triggers an ordinary step.
- The page follows the step through the fragments in the store, which the daemon serves from its loop without being tied up.
- A browser can follow several sessions at once, including one attended in a terminal.
- The browser can set the cancel flag of a session.
- The rest of the web UI is in section 5.7.

### 5.7 Human interfaces

**Overview**

- There are three interfaces, which arrive in order: the interactive CLI (milestone 1), the web UI (milestone 3) and the Redmine adapter (milestone 4). They are not mutually exclusive.
- From milestone 3 the web UI is the main interface. The CLI is then for emergencies, when the web UI is inconvenient or unavailable.
- Because a web UI is coming, the CLI stays plain: a command prompt and `$EDITOR`.

**Web UI (milestone 3)**

- The daemon serves it. How it does so, and how a page follows a response, are in section 5.3.
- It listens on 127.0.0.1 only, in plain HTTP. Access from another machine goes through SSH port forwarding, which keeps unknown clients out.
- There is no login. Whoever reaches it is treated as a senior developer.
- The daemon checks the `Host` and `Origin` headers of each request. This blocks requests made by other web pages open in the same browser.
- The prompt editor works on the session's pending prompt, the same one the CLI uses. The page saves it to the store periodically, as an auto-save. Meanwhile the browser holds the session (Q19).
- HTML in a model's response is shown as text, in a dimmed code style. Nothing is hidden and nothing is interpreted.
- The front end:
  - It is vanilla JavaScript, plus the user's own small framework, which removes boilerplate such as `MutationObserver` and XHR set-up.
  - A Markdown renderer from npm is acceptable.
  - Rollup bundles the JavaScript into one file. PostCSS with lightningcss bundles the CSS into one file.
  - Both bundles are embedded in the executable, which stays a single file.
- The feature list is Q19.

**Milestone 4**

This milestone is not fleshed out at this stage.

- A Redmine adapter. Ideas kept from the sources:
  - A session starts when an issue is assigned to the director's account, found by polling.
  - Issue statuses signal whose turn it is (Stalled while waiting for the human).
  - Judge reports are private notes.
  - Progress is reported at phase transitions only.
  - Director and developer exchanges stay out of Redmine, and there are no sub-tasks per role.
- The web UI may move from plain HTTP on localhost to HTTPS protected by Cloudflare.
- Each session has a permanent URL, which a Redmine issue links to.
- The web UI then needs a login:
  - Users are in the store, with a password hash and a TOTP key. The hash is Argon2id.
  - The login form has three fields: user name, password and TOTP code. TOTP is required. The staff's password managers, 1Password and KeePassXC, both support it.
  - Senior developers get basic user management: create, delete, reset a password, edit a TOTP key.
- A user has a profile: senior developer, junior or third-party developer, or end user. The profile decides what the web UI exposes and how the models are prompted.
- A single-session mode for novices, which is what a Redmine issue links to.
- The interview rounds, which help non-developers communicate with the system (Q10).

### 5.13 Per-role views

How the request for a seat is derived from the log. The function that builds a request, the layout of a request, its turns and its speaker labels are in the specification (section 5). This section covers the rest.

**Visibility (milestone 2)**

- From milestone 2, a seat sees only the rows that it sent or received. The filter is per seat and not per role, since each judge is a participant of its own.
- What follows from this rule:
  - The developer gets the director's brief, not the exchange between the human and the director.
  - A judge gets what is sent to it and its own reports, which keeps it stateless.
  - Information is at worst missing from a view, never leaked into it. What a seat lacks is given to it in a row addressed to it.
- A message for several recipients is one row per recipient, with no schema change. The copies may differ, as the review material of each judge can.
- The human's view is not filtered.
- The gaps that this rule leaves are in Q16.

**Files**

- All seats share one file selection, the judges included. A session typically has a working document with the goals and the design decisions, some reference files, and the files that are edited or created, all as relevant to the judges as to the developer.
- Whether a file can be editable for one seat and read-only for another is Q7.

**Another seat's edits (milestone 2)**

- The author of a response always sees its own blocks as written.
- A seat that reads another's response sees the applied blocks as written. A one-line note takes the place of each block that failed or was held, so the prose around it still points at something.
- The view filters the blocks with the `metadata` of the `edit` row, so nothing more is stored.
- Accepted: a block with elision does not show the lines that it removed.

**Restart points (milestone 2)**

- A summary or a brief that replaces a seat's older history is an ordinary message row, addressed to that seat and flagged in its `metadata` as a restart point.
- The seat's view starts at its latest restart point.
- The flag needs no column of its own, since the whole chain is read into memory anyway, for the file selection and for the human's view.
- Summaries are made in the log, never while a request is rendered, so every view can be reproduced.
- What triggers a restart point is Q16.

## 6. Open questions

The numbers of settled questions are retired, which is why the numbering has gaps.

### Q7. Context curation and lifecycle

What remains is for milestone 2 and later. The milestone 1 parts are settled.

- The representations of a file in context. The schema has three: full, line ranges and summary. How ranges and summaries are produced, and whether an interface is one of them, is shared with Q14.
- The principle of the early notes: the context is curated as the session goes, not compacted once it has grown too much. Whatever is brought in, a file or the output of a command, is first assessed in a side exchange like `btw`, and only the outcome enters the history.
- Exploring files (early notes). A model asks to explore one or a few files that are not in the context:
  1. The files are added to the context temporarily.
  2. The model is asked for a verdict on each file: not relevant, fully relevant, or partially relevant. With the last one it writes what is kept in place of the file: a Markdown summary, with notes and code snippets.
  3. The history is rolled back to the request to explore. The fully relevant files are added in full, and the partially relevant ones as their summaries. The others are noted as not relevant, so that the model does not ask for them again.
  4. The request is answered, and the model continues.
- Offering files (early notes). With `offer <files...>` the human submits files to the same three-way verdict. The history is rolled back to the point before the command, and the verdicts are applied.
  - It is refused in a session with no history, since relevance is judged against the goals.
- What a model can request about files (early notes): adding a file to the context and generating the response again, exploring files as above, and replacing a whole file with new content. Creating a file and editing one are in the specification (section 6). Milestone 1 has none of these requests. Which of them arrive later is open.
- How command output is summarised before it enters the history. The human's `run` waits for this in milestone 2. One idea: a lighter model receives the current history and the output, and is asked what conclusions to draw (the user's idea). The early notes had it done in a side exchange like `btw`, for the human's commands and the models' alike.
- Compaction: `compact`, `clear`, `restart` and an automatic threshold.
  - `restart` is self-aware compaction (early notes): the session's own model is asked to weed out abandoned ideas and to summarise the current goals, decisions and status, to start again from.
  - The interface would suggest it once the history reaches a given size. A `--restart-after N` option could trigger it automatically.
- Whether a file can be editable for one role and read-only for another. All seats share one selection (section 5.13), and `is_editable` is a single flag for now.
- Who changes the shared selection once the roles are separate, and when. On a large project, the director might add and remove files at milestones of the work, and restart the developer's history at those points (Q16).

### Q9. Commands

- Whitelisted `make` targets or direct argv entries such as `dune build @check`. The user's early preference was `make` alone, with a fixed set of targets such as `make test`, `make format` and `make build`.
  - A `Makefile` is editable, so an edit can change what `make test` runs. Direct argv entries, or build files that edits may not touch (Q18), keep the meaning of "the tests pass" out of the model's hands.
  - Compiling runs code too, through build rules and preprocessors. Every command therefore runs in the same sandbox under the same policy, builds included.
- The shape of the whitelist within `.dlb.toml`, and whether each entry carries its own writable paths, network mode and timeout (on the table).
- A formatter must write sources, while a test run must not.
- The human's `run` (also `!`) is in milestone 2. Whether and how it is sandboxed is open.
- How the `run` commands of a session are read back from its history, for the line history of the CLI. The schema may need updating.
- Whether an unlisted command waits for human approval or simply cannot be requested. **On the table:** it waits, and an approved one-off command runs under the most restrictive profile.

### Q10. Interview modes and identity

- This belongs to milestone 4. The outline of user accounts and profiles is in section 5.7.
- Three profiles: senior developer, third-party developer brought in for a day, non-developer stakeholder.
- The user's idea: for regular users the UI presents the director's questions one at a time, collects the answers and sends them in a single round.
- **On the table:** a structured `ask_user` tool carrying a list of questions, which each interface renders its own way.
- To specify for user identity: the account schema beyond the `pass` and `totp` columns of `participants`, the login session, user management, and what each profile may see and do.
- Whether a TOTP code that was already used is refused. This needs the last accepted time step stored for each user.

### Q14. File discovery

This belongs to milestone 2.

The user's outline, still fuzzy and to be fleshed out. Four stages of detail:

1. A tree of the repository, one line per file with a brief description. Paired files such as `.c`/`.h` or `.ml`/`.mli` share a line.
2. Interfaces for some files: `.h`, `.mli`, or POD plus signatures for Perl.
3. Entire files.
4. Partial files, when a file is large and much less than half of it is useful.

Mechanics:

- The tree is part of the base context, and models explore further through tool calls.
- The tentative exploration must not pollute the session history; only its result is kept.

Sub-questions:

- Where the one-line descriptions come from and how they stay current.
- How the tree scales on a large repository.
- How partial files are represented and kept valid after edits.
- Whether exploration uses the same fork mechanism as `btw`.
- The recipe format per language. A sketch is below.
- Which roles get discovery tools.
- How this relates to explore and offer in Q7.
- How recipes written as shell strings fit the rule that models only trigger exact argv commands (specification, section 1). The sketch fills placeholders in a shell string from the model's request.

**On the table**

- Discovery is something the model does, through three tools: `list_modules`, `show_interface`, and `show_source` with a line range. The tool caps how much enters the context.
- The sketch makes the index a tool call too, where the user's outline puts the tree in the base context.
- Each tool is backed by a shell recipe per language, in the configuration:

~~~toml
[discovery.ocaml]
index     = "find lib bin -name '*.mli' | sort"   # what exists
interface = "cat {path}"                          # the contract
source    = "sed -n '{from},{to}p' {impl}"        # on demand, by line range

[discovery.perl]
index     = "find lib -name '*.pm' | sort"
interface = "podselect {path}; grep -n '^sub ' {path}"
source    = "sed -n '{from},{to}p' {path}"
~~~

- The reason for interfaces over a repo map: an `.mli` file is already the summary, written by a human, with its doc comments. POD plus the `sub` lines is the Perl equivalent.
- A language that has neither gets a recipe built on `ctags -x`, and the roughness is accepted. This is a change of configuration and needs no parser.
- The model pulls what it needs over several turns: a module, then its interface, then a range of lines of its implementation. Nothing is sent with every request, which is cheaper and suits prompt caching.

### Q16. Control flow and state machine

- **On the table:**
  - Control decisions are tool calls, and edits stay as text. A decision read out of prose is ambiguous, since a hedged sentence is not a state transition.
  - The tools sketched so far:
    - director: `delegate(brief, files)`, `ask_human(question)`, `accept_work(summary)`;
    - developer: `submit`, `ask_director`, `ask_human`;
    - the triage tools of Q17.
  - `dlb` is the router. It reads the call, records it in the log, decides whose turn is next and returns the tool result.
  - A state list, where every transition is a tool call or a decision of `dlb` itself, never parsed prose:
    - briefing: the human and the director talk until the director calls `delegate`;
    - developing: the developer loops over edits and lint or test results, and leaves with `submit`, `ask_director` or `ask_human`;
    - director review: the director reads the submission, then either accepts it, which leads to review, or sends the work back to developing;
    - review: the judges work in parallel, and their findings are collected and merged;
    - triage: the director disposes of each finding (Q17). A `clarify` leads to waiting for human, accepted findings lead back to developing with a checklist, and no accepted finding leads to complete;
    - waiting for human: everything stops until the human replies, and the reply returns to the state that escalated;
    - complete: the human reviews the result, and any feedback starts a new briefing.
  - Each state exposes only its own tools. Fewer tools mean fewer wrong calls, and this enforces the state machine at no cost.
  - With a submission, the director gets a summary by `dlb` of the developer's last runs (tests run, passes and failures, lint status), not only the developer's own claim. Models over-report success.
  - Tool results serve as the error channel. For example, an edit that fails returns the nearest text, and the model corrects itself on its next turn.
  - A first version does not stream the turns that call tools, whose arguments arrive as pieces of JSON. How tool calls fit the fragments is open.
- The user has no experience with tool calling yet, so this needs a deliberate verdict. No source holds the mechanics of tool calling, so the assistant explains them first when this question is taken up.
- What the `tool` kind of history row records.
- Whether Ctrl-C during an autonomous phase needs more than the milestone 1 rule, under which the head stays unless the interrupted response is the direct answer to a human's prompt.
- Whether the autonomous phases need more than the milestone 1 outcomes of a response (specification, section 4, "Steps"), such as an escalation to the director.
  - A response cut by the output length limit, on a model without `prefill`, stalls the session in milestone 1. Milestone 2 must handle it without the human, perhaps by asking the model to work in smaller steps, coordinated through tool calls.
- Whether the director keeps the right to edit files once the developer exists.
- Which decision of the director makes a commit, and how it carries the commit message.
- Two gaps of the visibility rule, under which a seat sees only the rows that it sent or received (section 5.13). Both depend on who addresses whom:
  - Side exchanges. When the developer asks the human directly, the director never sees the answer.
  - Corrected blocks. A seat that reads a response gets a note in place of each failed block. The corrections are in a later response, which may not be addressed to it.
- What triggers a restart point of a seat's history (section 5.13).
  - One case is the director restarting the developer's history at milestones of a large project (Q7).
  - The user's outline: once satisfied with a milestone of the work, the director commits it, restarts the developer's history and sends it on to the next milestone.
  - If every `delegate` brief were a restart point, the developer would lose its context between rounds of one task.
- When thinking is replayed to the seat that produced it. As the assistant recalls it, a provider wants the thinking objects back unchanged when a turn continues after a tool call, and OpenRouter carries them as `reasoning_details`. To be checked. They are stored in that form.

### Q17. Review loop

- The user's outline: the director summarises the critique for the developer, who works through it one point per round and escalates when unclear.
- **On the table:**
  - Judges work independently in the first round, so that none anchors on another's critique. An optional second pass shows each judge the others' findings.
  - Judges return structured findings and not prose, because a model that summarises two critiques blurs or drops findings. A report holds:
    - a list of findings, each with an ID, a severity (`blocker`, `major`, `minor` or `nit`), a category (`correctness`, `spec-deviation`, `security`, `style` or `test-gap`), a file and a line range, a claim, its evidence, a suggested fix and a confidence;
    - a verdict, `approve` or `request_changes`;
    - the coverage of each item of the task list, such as `done` or `partial`. This catches an item that the developer skipped quietly.
  - The report comes through a `report_findings` tool or the provider's `response_format`. The tool is the more portable of the two across OpenRouter's providers.
  - Either way the parser is lenient: it strips fences, tolerates trailing commas, and asks again once with the error message.
  - `dlb` merges duplicate findings itself, by overlap of file, lines and category.
  - The director disposes of each finding with one tool call:
    - `accept(id)`: the finding goes on the developer's checklist;
    - `reject(id, reason)`: it is logged, and the judges see the rejection in the next round, so they do not raise it again;
    - `merge(ids)`: several judges found the same thing;
    - `defer(id)`: it is valid but out of scope, and goes on a follow-up list for the human;
    - `clarify(id, question)`: the director is unsure, and the question goes to the human.
  - The developer gets an ordered checklist in the director's words, never the raw critiques. Contradictory advice from two judges is then resolved before it reaches the developer.
  - Termination rules, since a judge that is asked always finds something:
    - only `blocker` and `major` findings block completion, and the others are reported to the human at the end;
    - judges see the earlier findings and their resolutions;
    - review rounds are capped, at three for example, after which the human is brought in;
    - scope is locked after the first round: a judge then raises a new finding only if it is a blocker or comes from a change made since the last review;
    - the developer's lint and test iterations are capped, after which it must escalate.
  - Judges receive the diff, the task document with its acceptance criteria, a rubric, and the test and coverage changes. Their files are those of the shared selection (section 5.13). They do not receive the whole repository, which bounds their cost.
- On a branch that `dlb` created, the judges' diff starts at the branch's base commit. What they diff against in a session that works in place, which has no branch of its own, is open.

### Q18. Sandbox and guard rails beyond the baseline

The baseline is in the specification (section 1): command sandboxing, file sandboxing and the secrets denylist.

- Whether a project's `.dlb.toml` is trusted as found.
  - A project file may override any setting, and a repository written by someone else can bring a tracked one.
  - Such a file could change the command whitelist (Q9). Once a provider has a URL setting, it could also send the requests elsewhere, with the user's own API key.
  - Milestone 1 has neither a whitelist nor a URL setting.
  - `direnv` asks the user to approve each new or changed file, which is one answer.

Everything below is on the table.

**Failure kinds**

- Each kind is reported to the model with its own message. Folding them into "command failed" wastes rounds.
- The kinds:
  - compile error, with the first few errors;
  - test failure, with the names of the failing tests and their assertions;
  - timeout, with a message that is still to be defined;
  - out of memory, where the kernel kills the process, seen as exit code 137. A kill by the timeout may look the same. To be checked;
  - sandbox set-up error, which is the tool's fault and not the model's.

**Guard rails inside the sandbox**

- Protected paths that edits may not touch: build files, tests, the tool's own configuration.
  - The project's `.dlb.toml` sits in the project root, so it needs this protection, from sandboxed commands as well as from edits. A session in a worktree of its own cannot reach it with edits, but a session that works in place can.
- Commands whose meaning the model cannot change (Q9).

### Q19. Web UI

This belongs to milestone 3. The architecture is settled (sections 5.3 and 5.7). To specify:

- The feature list. Ideas so far:
  - A list of all sessions with their states.
  - A file tree beside the prompt editor.
  - The size of each part of the context and the exact context are visible.
- What the web UI may do to a session that is attended in a terminal, beyond following it.
- The browser's hold on a session. Settled: a browser in which the human is writing a session's prompt holds that session, and a CLI refuses it as it does a claimed one. A browser can vanish without notice, so its hold can go stale, and taking it over is for when the human knows that nothing else is attending the session. Open:
  - how it is recorded, given that a browser has no PID and that the claim columns hold one;
  - how it is kept alive, which the periodic save of the pending prompt could do;
  - when it counts as stale;
  - how a CLI or another browser takes it over, as a last resort.
- How often the page saves the pending prompt (section 5.7).
- Whether a cancel from the web UI brings the human's prompt back as the pending prompt, as Ctrl-C does in the CLI.
- How the browser receives new fragments: polling, or a request the daemon holds until a fragment is ready.
- How a page gets the end of a response that it was following, since the fragments are deleted once the response is complete.
- Which Markdown renderer runs in the browser, and how it is made to show HTML as text.
- Display details of append-only rendering, such as a list split across fragments.
- Display thinking fragments differently than normal responses.
- Whether the JS and CSS bundles are committed to the repository or built at release time, which needs Node on the build machine.
- Whether other local users of a shared host, who can reach the port, are a concern before milestone 4.
