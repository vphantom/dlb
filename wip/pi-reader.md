# pi-reader (work in progress)

A Pi extension that replaces the stock `read` tool, to bring dlb's file exploration (DLB_BRAINSTORM.md, Q7 and Q14) to Pi.

Status: development can start. The only code so far is `pi-extensions/cache-probe.ts`, the test extension for the mechanism everything else rests on.

Labels:

- A decision is **settled** unless it is marked **proposed** or **open**. Sections 6 and 7 are open.
- A finding is one of:
  - **Tested**: run against Pi 1.12.0 with `openrouter/anthropic/claude-fable-5.2`, thinking level high.
  - **Read**: found in Pi's documentation or source, not run.
  - **Assumed**: believed, not checked.

## Pending changes

Proposed: the user has not reviewed them. The spec is on hold (PI_WIP.md, "Direction"). They are applied when the work on it starts again.

| Where | Change |
|---|---|
| Section 5, "`read`", the limit on `bash` | The content that the model saw through `bash` leaves the context with a distillation |
| "Changed files" | It moves to the change detector (PI_WIP.md) |
| "Pruning", and pi-editor.md, section 1, "Rejected" | New rule, from the user: a full copy of a file prunes the earlier `edit` calls on it. The response of such a call is omitted whole when it holds nothing else, which leaves no stub: the reason given against rewriting arguments no longer holds. Open: the same for a `write` that a later full copy follows, which pi-editor.md now never prunes |

What this spec and pi-editor.md take from pi-distill:

| Piece | In pi-distill | Then used by |
|---|---|---|
| A scan of the branch that tells what to remove, without state | `scan.ts` | pi-reader (pruning, `/files`, `/drop`), pi-editor (pruning) |
| A `turn_end` handler that returns `context_edit` entries | `index.ts` and `deliver.ts` | The same |
| The findings on `context_edit`, on the cache after an edit, and on what the providers accept | README.md, "What Pi allows" | Section 6, items 3 and 6 |

Open: whether the shared code is a module that each extension imports, or whether the handlers of each extension stay separate. Pi chains the `turn_end` handlers of several extensions, so both work.

## 1. Goals

1. A higher size limit for whole-file reads than the stock tool has.
2. The 4-way exploration. When the model reads a file whole, the model is first asked what it needs of it: nothing, the whole file, some line ranges, or a summary, with a reason. Only that outcome enters the session.
3. `/offer <paths>`: the user submits files to the same evaluation.
4. `/add <paths>`: the user puts files in the context in full, with no evaluation.
5. Pruning: when a full copy of a file enters the context, its earlier instances are replaced by a short note.
6. `/drop <paths>`: the user removes files from the context.
7. `/files`: the user lists the files whose content is in the context.
8. Change warnings: when a file whose content is in the context has changed on disk since the session last saw it, the model is told, once.

The user's priority is the correctness of the model's output. A focused context comes before savings from the cache.

## 2. What we know about Pi

Pi is installed in `/home/lis/.node_modules_global/lib/node_modules/@earendil-works/pi-coding-agent/`. Paths below are relative to it.

### The stock `read` tool

- Tested: output stops at 2000 lines or 50KB, whichever comes first, and ends with a notice such as `[Showing lines 1995-3994 of 5001. Use offset=3995 to continue.]`. The truncation is never silent.
- Read: the limits are constants in `dist/core/tools/truncate.js`, with no setting. `createReadToolDefinition(cwd, options)` takes no limit option.
- Read: the parameters are `{path, offset?, limit?}`, one file per call. A model may put several calls in one response, and Pi runs them concurrently (`docs/extensions.md`, "Tool Events").
- Read: images are detected and returned as attachments.
- Read: the stock renderer shows only the call while collapsed, and the content once expanded (`dist/core/tools/renderers/read.js`).

### Overriding a built-in tool

- Read: a tool registered under the name `read` replaces the stock one (`docs/extensions.md`, "Overriding Built-in Tools"; `examples/extensions/tool-override.ts`).
- Read: `promptSnippet` and `promptGuidelines` are not inherited, so the override sets its own. Together with `description`, they are how the tool is presented in the system prompt. No other change to the system prompt is needed.
- Read: renderers are inherited one by one. An override without `renderCall` keeps the stock one, and likewise for `renderResult`. The stock `renderResult` expects the stock `details` shape, `{truncation?, imageUnsupportedByModel?}`.
- Read: `createReadToolDefinition` is exported, so the override can delegate to the stock tool (`examples/extensions/built-in-tool-renderer.ts` does it).

### A tool may call the model before it returns

- Read: `execute` is plain async code. `ctx.modelRegistry.streamSimple(model, context, options)` sends a request of our own.
- This is why nothing needs rolling back. The evaluation never enters the session: the session only sees a `read` call and its result, which is the outcome. No placeholder result is needed either.
- Read: the protocol requires every tool call of a response to be answered by a tool result before anything else. This matters for the side request (section 3).

### The side request reads the session's prompt cache

Tested, with `cache-probe.ts`:

| Run | Session prompt (tokens) | Side request, read from cache | Side request, new tokens | Cost |
|---|---|---|---|---|
| From a tool, no file | 12,722 | 12,720 | 65 | $0.010 |
| From a command while idle, with `AGENTS.md` | 12,666 | 12,664 | 955 | $0.015 |
| From a tool, with `AGENTS.md` | 12,726 | 12,724 | 1,008 | $0.022 |

- The session request that followed the probe read 12,724 tokens from the cache: the side request does not disturb the session's cache.
- Each side request took 3 to 5 seconds for a one-word answer.
- Although the provider is OpenRouter, the model's API in Pi is `anthropic-messages`.

### Editing earlier context: `context_edit`

Read (`docs/session-format.md`, "ContextEditEntry"; `docs/extensions.md`, "turn_start / turn_end"):

- A `context_edit` entry replaces the content of an earlier entry in what the model is sent from then on. The original stays in the session file and in the UI.
- Targets may be user, assistant, tool-result or custom-message entries. A tool result whose content is replaced stays paired with its call, so content inside tool results is not an obstacle to pruning.
- Only handlers of `turn_end` and `agent_before_settle` may append one, by returning `entries`. Commands cannot. `turn_end` runs once per response, after its tool results are stored and before the next request.
- If several edits target the same entry, the latest wins.
- A `context_edit` only applies when it is on the path from the current leaf to the root (`buildSessionProjection` in `dist/core/session-manager.js`; `docs/session-format.md`: "navigating to a point before the edit reveals the target's original contribution again").

### Messages from commands

- Read: `pi.sendMessage({customType, content, display, details}, options)` adds a custom message, which the model sees as a user message. Without `triggerTurn`, an idle session stores it in the session file without starting a turn.
- Read: commands get `ctx.isIdle()` and `ctx.waitForIdle()`.
- Read: `pi.appendEntry(customType, data)` stores a custom entry, which takes no part in the context. This is how a command leaves a record for the handlers, since it cannot append a `context_edit`.
- Read: the `context` event is fired before each request, with a copy of the messages that a handler may change, for that request only.
- Read: `registerCommand` takes `getArgumentCompletions(prefix)`, for completion of a command's arguments. Pi's editor completes paths with Tab (`docs/usage.md`); whether it does so in a command's arguments is not known.

## 3. The side request

`cache-probe.ts` is the reference. What makes the cache hit:

1. Take the messages of the latest session request from the `context_with_system` event. They are what Pi sends, system message included.
2. Take the model's response from the `message_end` event (role `assistant`).
3. Send `[...convertToLlm(messages), response, ...tail]` through `ctx.modelRegistry.streamSimple` with:
   - the same model (`ctx.model`);
   - `reasoning`: the session's thinking level (`ctx.thinkingLevel`, with `off` as `undefined`);
   - `sessionId`: `ctx.sessionManager.getSessionId()`, which OpenRouter uses to route to the same upstream;
   - `disableContinuation: true`, so that the provider's thread state of the real conversation is not replaced (Pi's cache warmer does the same);
   - `signal`, so that Esc cancels it.

The tail:

| Sent from | Tail |
|---|---|
| A tool | One tool result for every call of the response. The results of the evaluated `read` calls carry one file each, and the last of them ends with the question. The others carry a placeholder, `[result pending]` |
| A command | One user message, with the files and the question |

Constraints that follow:

- The request must keep the session's tools, system prompt and thinking settings, or the cache misses. (Assumed for tools and thinking, from Anthropic's rules and from `isCacheWarmingReplayable` in pi-ai. In the tests they were identical.)
- So the verdict cannot be forced through a dedicated tool or a tool choice. It is plain text that we parse. The model also thinks at the session's level before answering: 83 to 243 output tokens for "OK" in the tests.
- The model may call a tool instead of answering. That is a failed evaluation.
- The cache expires (5 minutes by default; assumed). From a tool the side request always follows a session request closely. From `/offer` it may not, and then it pays for the whole context at the full price.

Usage: a tool returns the side request's `usage` in its result, and Pi counts it. When several calls share a side request, only the first returns it. A command reports it with `pi.appendUsage`.

## 4. Costs

Units: one input token at the normal price is 1. Reading from the cache costs 0.1, writing to it 1.25, output 5 (Anthropic's ratios).

C is the session's context, F the file, and K what is kept of it.

| | Once | Each later session request |
|---|---|---|
| Stock read | 1.25 F | 0.1 F |
| Evaluation, then its outcome | 0.1 C + 1.25 F + the verdict's output, then 1.25 K | 0.1 K |
| The evaluation, against the stock read | 0.1 C + 1.25 K + output more | 0.1 (F − K) less |

- When the verdict is `include`, K = F: the file is paid twice and nothing is saved. In doubt the verdict is `include` (section 5), which makes this case more frequent. Accepted: correctness comes first.
- Example: C = 50,000 and F = 8,000. The evaluation costs 5,000 + 10,000, against 10,000 for a stock read. If the verdict is `skip`, each later request saves 800, so it pays for itself after 7 requests. Context space is saved from the start.

Known overheads, accepted:

- Every evaluation reads the whole context from the cache, 0.1 C, however many files it holds. Hence the rule for small files, and one evaluation for all the whole-file reads of a response (section 5).
- Line numbers add to the file in the side request: about two tokens per line (assumed).
- The new part of a side request (the file and the question) is billed as a cache write, 1.25 instead of 1, because Pi marks the last message of every request for caching. That cache entry is never read, since the session continues from the outcome. The loss is a quarter of the file's tokens per evaluation.
- Pruning or dropping an instance changes the context from that point: everything after it, S tokens, is written to the cache again instead of read, about 1.15 S once. For a file added early in a long session, that is most of the session.
- A change warning may lead the model to read files again: an evaluation, and the pruning that may follow. A formatter run after every edit triggers it every time.

## 5. Design

### Declarations

The field names are proposed.

```ts
// What the session saw of a file on disk.
type FileState =
  | { exists: false }
  | { exists: true; size: number; mtime: number; sha256: string };

// What an instance holds of its file ("Pruning").
type Kind = "full" | "ranges" | "summary" | "lines";

// In the `details` of every instance: a `read` result, or a custom message of /offer or /add.
type Instance = {
  path: string; // Resolved.
  kind: Kind;
  state: FileState;
};

// A custom message also has an id of our own, by which the `context` handler finds it.
// The handler finds a tool result by its tool call id.
type MessageInstance = Instance & { id: string };

// The data of the custom entry that /drop stores.
type Drop = { paths: string[] }; // Resolved.
```

### `read`

The path is resolved as the stock tool does. The first case that applies:

| Case | Action |
|---|---|
| An image | Delegated to the stock tool. Images take no part in the rest |
| With `offset` or `limit` | Delegated to the stock tool, with no evaluation: the model asked for specific lines and gets them, within the stock limits. The result is an instance of the kind `lines` |
| A whole file | By size, below |

Whole files, for the three ways in:

| Size | `read` | `/offer` | `/add` |
|---|---|---|---|
| Over 125KB | Refused, with an error that says why and what to do instead, such as `File is 310KB; whole-file reads stop at 125KB. Read part of it with offset/limit, or search it with grep.` | Refused, with a notice | Refused, with a notice |
| Under 1KB | Returned in full, with no evaluation, which could not pay for itself (section 4) | As `read` | In full |
| Any other | Evaluated | Evaluated | In full |

- A later `read` of the same path is evaluated again, since goals change.
- Limit: what the model saw of a file through `bash` (`cat`, `sed`, `grep`) is unknown to the extension. It is not evaluated, and `/files` and `/drop` do not know of it. A guideline discourages it; nothing prevents it.

### The evaluation

A *batch* is the set of files that one side request evaluates: the whole-file reads of one response that need an evaluation, or the paths of one `/offer`.

- Files are evaluated together because they are related: what is needed of one depends on the others. The price is a longer answer to parse.
- For `read`, the batch is built from the response (section 3), not from the order in which Pi calls `execute`. The first `execute` to need it sends the side request, and the others await the same outcome. This holds whether Pi runs the calls concurrently (the default) or one after the other.
- Proposed, a first value: a batch holds at most 250KB of files. Beyond it, the files are split in call order into several batches, evaluated concurrently.
- A path that appears twice in a batch is evaluated once. The later call returns a note that points to the first.
- Each file gets a number, from 1, in call order. The side request carries each file under its number and path, with a line number before each line, then the question.
- Line numbers were chosen over the alternatives (quoting the first and last lines of each range, as in Aider's search blocks; cutting the file into sections) because they are the most reliable way to get ranges from a one-off question, and they need the lightest prompt. The price is that the numbered copy cannot be reused: an `include` pays for the file again, without numbers.

The model answers with one block per file, whether the batch holds one file or several:

```
# VERDICT 1: skip
Generated code, nothing to learn from it.
# VERDICT 2: include
# VERDICT 3: ranges 123-234 345-456
Only the parser matters here. Its token types are in src/lexer.rs: read it next.
# VERDICT 4: summary

Markdown here.

## It may hold headings of its own

Etc.
```

| Verdict | Meaning | The text of the block | What the session gets |
|---|---|---|---|
| `skip` | Nothing in the file is needed, beyond what the context already holds of it | An optional reason | A note that the file was read and judged not needed, and the reason |
| `include` | The file is needed in full | An optional reason | The reason, and the file, without line numbers |
| `ranges A-B C-D ...` | These lines are needed | An optional reason | The reason, and those lines, without line numbers, with a marker such as `[lines 51-119 omitted]` for each gap |
| `summary` | A summary is enough | The summary | The summary |

The result:

- Every result but an `include` without a reason starts with a line saying what it is and that it was the model's own verdict on reading the file, since the session's model does not remember giving it (section 2). The reason follows.
- A reason is therefore a note to self: it tells the session's model why.
- A reason may also say what to do next: other files to read, or a file to read again, whether its verdict is from this batch or from an earlier one. This is how an exploration widens. The model stays in control: it reads what its reasons suggest, and each new read is evaluated with what was learnt since.
- To get more of a file later, the model reads it again, whole or by lines.

Earlier copies, and doubt:

- The evaluation sees the earlier instances of each file, at no extra cost, since they are in the cached prefix. A verdict is therefore about what more is needed: `skip` means that nothing more is needed, and `ranges 200-250` that these lines are needed too.
- After `skip`, `ranges` and `summary` the earlier instances stay. After `include` they are pruned, since the full copy replaces them ("Pruning"). The question says so.
- In doubt, `include`. The more so early in a session, when no plan is settled yet and what is needed of a file is hard to tell.

Parsing:

- The verdict lines are the lines of the response's text that start with `# VERDICT <number>: `. Thinking is ignored. The text between a verdict line and the next, or the end, is the text of the block, trimmed.
- `ranges`: pairs `A-B`, inclusive, separated by spaces. Commas are tolerated but the prompt does not mention them. Ranges are clamped to the file, sorted and merged.

| Failure | Effect |
|---|---|
| A number that the batch does not hold | The block is ignored |
| A number that appears twice | The last block wins |
| A file without a valid verdict: no verdict line, an unknown verdict, no valid range, an empty summary | The file is returned in full, as `include` would |
| The side request fails as a whole: a tool call, an error | Every file of the batch is returned in full |

### `/offer <paths>`

- Only while idle, and refused when the session has no history, since relevance is judged against the goals (as in dlb).
- The paths are processed at once, while the cache is most likely still valid. The files that need an evaluation form one batch, with the tail of section 3 for commands.
- Each outcome is stored at once with `pi.sendMessage`, as a custom message of its own, without starting a turn. One message per file lets pruning target a file at a time. The model sees them with the next prompt.

### `/add <paths>`

No evaluation and no request: each file is stored in full as a custom message. It costs nothing until the next prompt.

### Pruning

An *instance* of a path is a tool result or a custom message that holds content of the file. A *full* instance holds the whole file, and a *partial* one holds part of it, or a summary.

| Kind | Source | Full or partial | Prunes the earlier instances of its path | Pruned by a later full instance | Covered by a later drop |
|---|---|---|---|---|---|
| `full` | A whole-file `read` that returned it all (an `include`, a failed evaluation, a small file), a message of `/offer` with the same outcomes, a message of `/add` | Full | Yes, full and partial | Yes | Yes |
| `ranges` | The outcome of a `ranges` verdict, from `read` or `/offer` | Partial | No | Yes | Yes |
| `summary` | The outcome of a `summary` verdict, from `read` or `/offer` | Partial | No | Yes | Yes |
| `lines` | A `read` with `offset` or `limit` | Partial | No | Yes | No |

- A `skip` result holds nothing of the file and is not an instance: it is never pruned, and `/files` does not list it. Errors and refusals are not instances either.
- Partial instances add to each other, and to a full instance before them.
- Pruning is systematic. Size and the state of the cache are not considered.

The reasoning:

- Only a full copy holds everything that the earlier instances held. Pruning on anything less may remove context that the model relies on.
- Models often explore a file with `grep` and many range reads, across several files in turn. Those reads add to each other.

Consequences, accepted:

- Partial instances of one file accumulate, and may overlap.
- After an edit, older partial instances are out of date beside newer ones. The model knows what it changed, and the change warnings cover the rest.
- What clears them: an `include` or `/add`, and `/drop` for all but the reads of lines.

Mechanism:

- *The scan* reads the branch and tells, for each instance, whether it is *live*, pruned by a rule, or covered by a drop. It works from the rules, not from the `context_edit` entries present. It reads the `Instance` in `details`. It serves the two handlers below, `/files`, the report of `/drop` and the check for changed files.
- The scan keeps no state: everything comes from the session file.
- A `turn_end` handler returns one `context_edit` for each instance that is not live and has none yet. The replacement is a short notice, such as `[Pruned: a full copy of this file entered the context later]`.
- A `context` handler puts the same notice, for the same instances, in the messages of each request. The notice must be the very text of the `context_edit` that follows, or the cache is written twice.

| Cause | The next request goes without the old copies through | The `context_edit` is recorded by |
|---|---|---|
| A `read` | The `turn_end` of its response. Several reads in one response are pruned together: the cache is invalidated once, from the earliest pruned instance | The same `turn_end` |
| `/offer`, `/add`, `/drop`: no turn ends | The `context` handler, with the next prompt | The `turn_end` after the first response to that prompt |
| The same, when Pi is closed before the next prompt | The handlers of the resumed session. Nothing is lost | As above |

Tree navigation (`/tree`, and likewise `/fork` and `/clone`):

- Going back to an earlier point undoes the prunings and the drops made after it (section 2, `context_edit`): those instances are sent in full again. A pruning made before that point stays, and the instance that caused it is before that point too.
- No path is therefore left with pruned copies only, and nothing needs to be announced to the model.
- On the new branch, the handlers prune as the rules require.
- Going back does not undo changes on disk: a copy that returns may be older than its file ("Changed files").

### `/drop <paths>`

The companion of `/add`: the user removes files from the context, and the conversation about them stays.

- Only while idle. Paths are exact, relative or absolute, and resolved as `read` does. Without arguments, it shows its usage.
- It stores a `Drop` with `pi.appendEntry`. No request is made.
- A drop covers the instances of its paths that come before it on the branch, but for the kind `lines`: reads of specific lines are small, and part of the model's trajectory.
- A covered instance is replaced by a notice of its own, such as `[Dropped by the user. Read the file again if you need it.]`, through the mechanism of "Pruning".
- A drop is not a ban: a later `read`, `/add` or `/offer` of the path works as usual.
- The user is told, for each path, what was dropped and what remains: `Dropped src/a.rs: 1 full copy, 48KB. 3 reads of lines remain.` A path with nothing to drop is reported too.

### `/files`

- Lists the paths that have a live instance, as the scan tells: a file dropped a moment ago is already absent.
- For each path, relative to the working directory: the kinds held and their sizes in the context, such as `src/a.rs: full 48KB` or `src/b.rs: ranges 12KB, 3 reads of lines 4KB`.
- Shown to the user only. Nothing is stored, and nothing is sent to the model.

Completion of paths, for `/add`, `/offer` and `/drop`: Pi's own Tab completion if it works in a command's arguments (section 6). Otherwise `getArgumentCompletions`: from the file system for `/add` and `/offer`, from the list of `/files` for `/drop`.

### Changed files

The session records a `FileState` each time it sees a file. The hash comes from Node's own `node:crypto`: no dependency is added.

- In the `details` of every instance.
- In the `details` of every `edit` and `write` result, stock or overridden. A `tool_result` handler reads the file after the tool ran, whether it succeeded or not, and adds the state.
- In the `details` of every change warning.

The *known state* of a path is its latest record on the branch. Like the scan, this keeps nothing outside the session file.

The check covers the paths that `/files` lists. A file with the size and the modification time of its known state is unchanged. Otherwise it is hashed, and it is changed when the hash differs.

| The check runs in | When | It catches the changes made | It returns the warning as |
|---|---|---|---|
| `before_agent_start` | For every prompt | By the user, by git, and by a branch left with `/tree` | Its `message` |
| `turn_end` | When the response had tool results | Through `bash`: formatters, generators, `sed -i` | A `custom_message` entry |

The warning:

- One custom message for all the changed paths, displayed to the user too.
- It names the paths, and says which were deleted. It holds no diff. For example: `[Changed on disk since this session last read or wrote them: src/a.rs, src/b.rs (deleted). Earlier copies and line numbers are out of date. Read again the files that you still need.]`
- It records the new states, so a change is reported once.
- It prunes nothing. The model reads again what it still needs, and those reads are evaluated and prune as usual.

Consequences:

- The model's own `edit` and `write` are never reported, since their results record the new state. The earlier copies are out of date all the same, and the model knows what it changed.
- A change made through `bash` in the same response as an `edit` of the same file may be recorded with that edit, and go unreported. Accepted.
- After `/tree`, the known states are those of the branch entered: every file that the branch left behind changed is reported with the next prompt, after the summary if one was requested.

### Display

- The stock `renderCall` is kept.
- Our `renderResult` shows one line with the verdict (`skip`, `include`, `ranges 10-50 120-180`, `summary`, or that there was no evaluation), then what the stock renderer shows.
- `onUpdate` can report that the evaluation is running.

## 6. To verify during development

1. A batch: ask for two whole-file reads and another tool call in one response. Expected: one side request, a file in each of the two `read` results, the question at the end of the second, and a placeholder for the other call. `cache-probe.ts` already sends placeholders, but no run had other calls.
2. The context for `/offer` when messages were added since the latest response (a `/add`, an earlier `/offer`): the probe uses the latest request and its response, which misses them. Append the entries added since, and compare payloads as the probe does. Also needed: a source for the context when nothing was captured, right after a resume (`buildSessionContext` is exported).
3. `context_edit` from `turn_end` on a tool result and on a custom message: that the next request carries the replacement.
4. A 125KB tool result: accepted, and displayed sensibly.
5. Our `details` and `renderResult` beside the stock `renderCall`.
6. Another provider or model (GPT, Gemini), where caching rules differ.
7. After `/tree` to a point before a pruning, the next request carries the original content of the pruned instance.
8. A `tool_result` handler adding to the `details` of the stock `edit` and `write` results, failed ones included: the stock renderers still work (`write` has no `details` of its own). Otherwise, record these states in `custom` entries from `turn_end`.
9. A `custom_message` entry returned by `turn_end` in the middle of a tool loop: the next request carries it after the tool results, and the provider accepts it.
10. Where the `message` of `before_agent_start` lands relative to the prompt.
11. The answer format with a batch of several files, on a mid-tier model (Haiku): a block for every file, and summaries that end where the next block starts.
12. The messages of the `context` event carry what identifies our instances: the tool call id of a tool result, the `details` of a custom message. Otherwise, match on timestamps.
13. After a `/drop`, the next request carries the notice from the `context` handler, and the one after carries the same bytes from the `context_edit`: the cache is written once.
14. Tab completion of paths in the arguments of a command. Otherwise, what `getArgumentCompletions` receives when there are several arguments.

## 7. Left to write during development

- The wording of the question, for `read` and for `/offer`. It must say not to continue the task and not to call tools, and give the rules of "The evaluation": the four verdicts and the answer format, reasons as notes to self that may name files to read, `include` in doubt, and what becomes of the earlier copies.
- The format of line numbers, as compact as possible, for example `12|text`.
- The first line of the results, the notices of a pruning and of a drop, and the change warning: clear, and short.
- The report of `/drop` and the list of `/files`.
- The tool's `description`, `promptSnippet` and `promptGuidelines`. They must say:
  - the 125KB limit;
  - that whole-file reads may return part of a file or a summary, and that reading again gives a fresh verdict;
  - that the whole-file reads of one response are evaluated together, which makes them the way to explore related files;
  - that reads with `offset`/`limit` return the lines as asked, and suit a model that knows what it is looking for;
  - that only a full copy replaces the earlier reads of a file.

## 8. Later, maybe

- Our own cache markers, through `onPayload`. They could remove the wasted cache write of each evaluation, and make an `/offer` on a cold cache leave an entry that the next session request reuses. Specific to Anthropic's payload, not tested.
- A threshold for small files relative to the context, in place of the fixed 1KB.
- Edits make earlier copies of a file stale. pi-editor.md prunes them on `write`, and leaves them on `edit`.
- A diff in the change warning, as in dlb's `changed` rows, when the session holds the earlier content in full.
- A cheaper model for the evaluation. It would not share the cache, and would pay for the context in full, or need a digest of the goals.

## 9. Order of work

1. The `read` override: the 125KB rule, delegation for images and ranges, small files, `details` with the state of the file, no evaluation yet. Useful by itself.
2. `/files`
3. Pruning: the scan, `context_edit` from `turn_end`, the `context` handler. Then `/drop`.
4. Changed files: the records of `edit` and `write`, the two checks, the warning.
5. The evaluation: the answer format and its parser for any number of files, first with one file per response, then with batches.
6. `/add`, then `/offer`.
7. Display.

## 10. Testing from inside spi

Pi can run nested, in print mode, with an extension loaded from the working directory:

```sh
CACHE_PROBE_DIR=/tmp/cache-probe pi --no-session \
  --model openrouter/anthropic/claude-haiku-5.5 -e ./cache-probe.ts -p \
  "Step 1: read DLB_BRAINSTORM.md. Step 2: in a separate turn, call cache_probe. Step 3: reply 'done'."
```

- Several messages may follow `-p`. A later one may be a command: `-p "Read DLB_BRAINSTORM.md, then reply 'done'." "/cache-probe CONTRIBUTING.md"`.
- `--mode json` prints the events, including the usage of every response.
- The context must be large enough to be cached at all: in the tests, reading the brainstorm file first was enough.
- `--model` selects the model, and takes a thinking level as a suffix (`...:high`). Tested with Haiku: the probe hits the cache there too, and its side request cost $0.0002 and took 0.6 s, against $0.01 and 3 s with Fable. Use Haiku for the mechanics, and Fable to check verdicts.
- With Fable, each such run costs a few cents.
- For interactive use, the user copies the extension to `~/.pi/agent/extensions/`.

## 11. References

- `wip/cache-probe.ts`: the side request, and the comparison of payloads.
- Pi `docs/extensions.md`: events, `ctx`, custom tools, overriding built-in tools, `pi.sendMessage`, `pi.appendUsage`.
- Pi `docs/session-format.md`: entries, `context_edit`, how the context is built.
- Pi `examples/extensions/tool-override.ts`, `built-in-tool-renderer.ts`, `qna.ts`.
- Pi `dist/core/tools/read.js` and `dist/core/tools/renderers/read.js`: the stock tool and its renderer.
- DLB_BRAINSTORM.md, Q7 and Q14: the dlb notes this comes from.
- `wip/pi-editor.md`: the `edit` and `write` overrides, developed after this, which add `write` to the pruning.
