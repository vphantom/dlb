# distill

A Pi extension that removes exploration from the context once its conclusions are known.

- The model calls the `distill` tool with notes to self. The calls of `bash`, `grep`, `find` and `ls` then leave the context with their output. The notes come back as a summary, in a user message.
- `/distill` lets the user ask the model for that call. The footer shows `distill:31.8KB` when `/distill` would make a request.
- The model gets a *size note* at the end of a `bash` result when a distillation would remove 40KB or more: `[distill: 14 tool calls with their output, 62KB, can leave the context. ...]`. Without one, the model must not distill unasked. This part is built, but not settled ("Open").
- The session file and the UI keep everything.

The code has the rules (`scan.ts`), the texts for the model (`index.ts`, `deliver.ts`, `request.ts`, `note.ts`) and the display (`display.ts`). This file has what the code cannot show: the reasons, the options that were ruled out, the costs, and the findings from test runs.

A finding is **Tested** (it was run), or **Read** (in the documentation or the source of Pi, 1.10.0 to 1.12.0). The full tables of the test runs are in Git: `git show f0ff3d3:pi-distill.md`.

## Goals

The aim is token efficiency and a focused context, in the session of any model.

1. A model often works in two parts: commands and searches to find things out, then edits or an answer. After the first part, only its conclusions are useful. The same holds for edits made through `bash`: once they are done, only their effect is useful.
2. The model writes the conclusions itself, because only the model knows which facts of the output it still needs.
3. What the user wrote, what the model wrote for the user, and what the model read with `read` stay as they are. A distillation therefore loses nothing but what the notes leave out, however far back it reaches.
4. Nothing is removed without a request of the model or of the user.
5. The saving starts inside a run: the edits that follow an exploration already run on the reduced context.

## Decisions

All are settled, but for the last two, which are proposed: they are built, and "Open" has their faults.

| Decision | Reason |
|---|---|
| The notes come back as a user message, as the summary of `/compact` does. The response that holds the `distill` call is omitted | Notes that stay in the call are statements of the model without a visible source. The model takes them for invented, and may make an edit again ("Findings on models") |
| That message says that it is from the harness and not from the user, that the model called `distill`, and how many calls of which tools were removed | A model may take a statement of the user for a claim to check, and edits that stay with nothing before them for a pattern to continue ("The size note") |
| A distillation covers the whole branch. There is no checkpoint | A span that starts at the previous `distill` would miss what that call left: a temporary file deleted since, a distillation that Esc interrupted, a branch entered with `/tree`. Only command output is at risk |
| A response is omitted only as a whole, with its prose and thinking. A response that also holds a kept call stays, and only the results of its removable calls are replaced | This leaves the shape of an ordinary tool loop. A stub where the model's own output was may be taken by the model for what it wrote, and signed thinking blocks may forbid the change. Omitted responses have nearly no prose ("Measurements") |
| The name of the tool decides, not the content of a command | One `bash` call often holds many commands of different kinds ("Measurements") |
| A tool that the rules do not name is kept | The tools of other extensions have results that nothing else holds |
| `/distill` makes no request below 20KB (`MIN_BYTES`). The tool has no such limit | Below some size, the request and the notes cost more than the removal saves ("Costs"), and the user may type `/distill` often. 20KB is about 5,000 tokens, an estimate to adjust with use |
| The notes list every file that the removed commands changed. Nothing checks it | A check of modification times costs more. pi-reader will detect such changes |
| Proposed: the extension tells the model the size, not the reverse. A size note goes on the last `bash` result of a response from 40KB (`NOTE_BYTES`), and again after each 20KB more (`NOTE_STEP`). The guidelines forbid a distillation without one | A model cannot tell how much output its context has: GPT distilled 2KB, and Sonnet let 90KB accumulate ("A task of many small steps"). The model decides only what it alone knows: whether its investigation or change is at an end |
| Proposed: `turn_end` adds the size note with a `context_edit`, and the scan finds the latest one | Only there are all results of a response known, in the order of their calls, also when Pi runs them in parallel. Nothing is held in memory: a distillation removes the size notes with their results. The result was not sent yet, so the cache is not written again. The price: the UI does not show the size note |

## Rejected options

| Option | Why not |
|---|---|
| An automatic distillation: when the run ends, or above a size | A run may end on a question to the user, half-way. A removal that nobody asked for is where a bad surprise may be |
| The calls stay, and only their results are replaced | The model trusts its notes then too, but this removes 38% of the bytes instead of 56%. The difference is mostly thinking. It is the fallback, if a model does not trust the message |
| A subagent for exploration ("scout") | It starts without the context, so the brief must carry the goals, and its report is filtered by a model that does not know them. The main model must decide before it explores, which is when it knows least |
| A question to the model on the output of each command | Commands come in sequences, where each output decides the next command. A request for each one costs more than the sequence, and the conclusion exists only at the end |
| Checkpoints set by the model or the user (`/checkpoint`) | A distillation of the whole branch needs none |
| IDs, or a list of the calls to remove, in the arguments | The rule goes by the name of the tool, which the model sees on each call. IDs cost output, and make a judgement call of a fixed rule |
| Rules on what a `bash` command does: keep a table of contents, keep an edit | Only the model can tell which output of a call with many commands matters |
| A list of the removed calls beside the notes | It changes nothing in the tests, and costs a line for each call |
| A notice in place of each removed run, added by a `context` handler | Every request would be rewritten, and Pi's own counts and compaction would not see it |
| A summary by the model of the whole run | The model's prose and the kept calls are exact. Only the removed output needs words, and the notes are those |
| Tree navigation, as `/tree` does | `ctx.navigateTree()` is for commands only, and rejects while a response is active (Read) |
| The removal of the arguments of removable calls in a response that stays | They are 0.4% of the context, and it would rewrite the model's own output |
| The notes stay in the `distill` call, and its result confirms the removal | Haiku disowned such notes in 5 of 5 runs of the *script* task, with three wordings of the result ("Findings on models"). Not tested with other models |
| The notes in a system message | Read (`pi-ai`, `SystemMessage`): only some providers accept a system message in the middle of a conversation. For the others, Pi adds its text to the system prompt at the start, so each distillation would write the whole cache again. Not tested |
| A size note on each `bash` result, as a meter | A line that repeats reads as an instruction that repeats. Below the size where a distillation pays, it asks for no decision. Not tested: it may make a model cut its output short to save tokens |
| A minimum time between two size notes | The context does not grow with time, and the test runs would not repeat |
| The size note added by a `tool_result` handler | It runs before the results of the other calls of the response are known, and in the order in which parallel calls end |

## Costs

Units: one input token is 1, reading from the cache 0.1, writing to it 1.25, output 5.

C is the context, R what is removed, T what stays after the first removed entry (the *tail*), and N the notes.

| | Once | Each later request |
|---|---|---|
| The `distill` call, when it is a response of its own | 0.1 C + 5 N more | |
| The next request | 1.15 T more, because the tail is written to the cache again. 0.1 R less | 0.1 R less |

- Example: C = 100,000, R = 40,000, T = 5,000, N = 500. The cost is 10,000 + 2,500 + 5,750 − 4,000 = 14,250, and each later request saves 4,000. The distillation pays for itself after 4 requests. The space in the context is saved at once.
- The tail is small when the model distills immediately after an exploration. It grows with every kept entry after the first removed one: large reads between the commands make a distillation dear.
- A distillation may reach far back: a temporary file written before an earlier distillation and deleted since puts its `write` call in the next one. The tail is then most of the session. Accepted: about the price of one request without the cache.
- A model that distills after every command pays 0.1 C each time for little. The guidelines must prevent it.

## What Pi allows

pi-reader.md, section 2, "Editing earlier context", has the facts on `context_edit`. In addition:

- Tested: `turn_end` may return a `context_edit` with `replacement: null` for a response with tool calls and for each of its results. The next request carries neither. Anthropic (thinking blocks of the responses that stay), OpenAI and Google (thought signatures) accept such a context.
- Tested: the request after a distillation reads from the cache up to the first removed entry.
- Tested: a `context_edit` cannot add a message, but `turn_end` can return a `custom_message` beside its edits. The next request has it as a user message, at the end of the context.
- Read: `/compact` sends its summary as a user message too (`dist/core/messages.js`).
- Tested: the `toolResults` of `turn_end` carry the `details` of each result.
- Tested: a result with `terminate: true` makes Pi skip the request that would follow, when every result of the response says so. `turn_end` still runs, and its edits are recorded.
- Tested: Pi does not wait for the run that `pi.sendMessage` starts from a command. In print mode the next prompt then fails. `await ctx.waitForIdle()` in the command prevents it.
- Tested: compaction and the context size in the footer follow the distilled context. A session of 242K tokens went to 40K with one call.
- Read: going back with `/tree` to a point before a distillation undoes it. The next distillation covers the entries again.
- Tested: in print mode, as for a subagent, the tool is declared and works.

## Findings on models

Tested with Haiku 5.5, five runs of each task ("Testing a change of the texts"). A model that no longer sees its calls does not trust notes that stay in its `distill` call: it takes the calls for never made, and the notes for invented. The cause is how the notes are delivered:

| Variant | *Script*: disowns its notes | *Real*: disowns its notes | *Real*: calls after the first `distill`, in all five runs | Mean cost of a *real* run |
|---|---|---|---|---|
| Calls removed, notes in the call | 5 of 5 | 1 of 5 | 12 | $0.0047 |
| Calls removed, notes in a user message (as built) | 0 of 5 | 0 of 5 | 0 | $0.0033 |
| The same, with a list of the removed calls | 0 of 5 | 0 of 5 | 1 | $0.0032 |
| Calls kept, only their results replaced | 0 of 5 | 0 of 5 | 5 | $0.0035 |
| A subagent explores, no distillation | | 0 of 5 | 10, of which 5 are its first and only edits | $0.0035, child included |

- Not separated: whether the role of the message, its wording or the absence of the `distill` call makes the difference.
- With the notes in the call, a guideline that says that the removal is expected made it worse: 15 calls after the first `distill` in three runs, and one run made its edits again.
- When the `distill` call is gone, a model that was told to distill calls it again. The message must say that `distill` was called.
- GPT 6.3 Astra follows the texts to the letter. It checked its edits, distilled, no longer saw the check, and checked again, up to ten times. Two changes stopped it: the message says that the summary comes from real output and needs no check, and the guidelines set a size and exclude short lookups.
- A guideline against distilling "when your next step uses the output" is too strong: Haiku then distilled in none of four long runs.
- Opus 5.6, Fable 5.2, Sonnet 5.6, Gemini 4 Neon and GPT 6.3 Astra each called `distill` unasked in 2 of 2 runs of the *long* task. The context went from between 13K and 69K tokens to between 4K and 10K. Each report, edit and later answer on removed facts was right. No model disowned its notes, made an edit two times, or got an error of its provider.
- Haiku 5.5 seldom distills unasked: 1 of 4 runs of the *long* task, and 0 of 4 on a task of three requests.
- `/distill`, with Haiku (3 runs), Opus and Gemini (1 run each): the run ends at the call without another request, and the context goes from between 13K and 18K tokens to between 3K and 6K. One run of Haiku said later that its notes did not have the facts.
- Reported by the maintainer, in daily use: sessions with many tool calls go from more than 100K tokens to between 10K and 30K, again and again.

### A task of many small steps

Tested with the *steps* task: ten tickets, each with two or three `bash` calls and then a line appended to a file with `bash`. No model was told about `distill`. *Old* guidelines: "When about five or more ... calls, or a few with long output, have given their conclusion". *New* guidelines: those calls "are still in the context, and the latest of them have given their conclusion". Sizes are of `bash` output.

| Model | Old | New |
|---|---|---|
| Opus 5.6 | 0 of 2 runs distilled. 14KB stayed | 1 of 2 runs distilled, one time, after 16 calls (12KB) |
| Sonnet 5.6 | 0 of 1. 96KB stayed, in a context of 61K tokens | 0 of 2. 17KB and 91KB stayed |
| Gemini 4 Neon | 9 distillations in 1 run, of 2 to 7 calls (8KB to 15KB) each | 10 in 1 run, of 4 to 7 calls each |
| GPT 6.3 Astra | 5 in 1 run, of 4 to 6 calls (2KB to 7KB) each | 6 in 1 run, of 3 to 8 calls (1KB to 7KB) each |
| Haiku 5.5 | 0 of 1 | 0 of 1 |

- Each run recorded 10 of 10 tickets correctly.
- The new guidelines change little, in both directions. Sonnet and Opus accumulate, and Gemini and GPT distill after each ticket or two, with each wording. For GPT, most of these distillations cost more than they save ("Costs").
- A third wording, which added "or before you start the next part of a long task" to the moments, changed nothing: Opus 1 of 2, Sonnet 0 of 2 (95KB stayed), Haiku 0 of 1. It is not in the code.
- In the runs without a distillation, the thinking of Sonnet and of Opus does not name `distill` one time. Assumed: in the middle of a sequence of equal steps, these models do not recall a guideline of the system prompt. In the *long* task, both distill at one moment only: after the last edit, before the answer.
- The *long* task with the new guidelines, two runs each: Opus, Sonnet, Gemini and GPT distilled unasked in each run, not in the middle of the search, and each later answer on removed facts was right. Haiku distilled in 0 of 4 runs. GPT, two runs of the *real* task: no distillation of its three short calls, and no repeated check.

### The size note

Tested, one run for each cell but where it says otherwise, without a word about `distill` in the prompts. The *arc* task is one investigation of 14 calls with 86KB of output: a size note comes after call 7 and after call 10. Two texts of the size note:

- *Text 1*: "Call distill when the goal that you now work toward is reached, not before."
- *Text 2*, in the code: "If your next call continues the same investigation or change, make it. Call distill only before you start on something else, write, edit or answer."

| Task | Model | Text 1 | Text 2 |
|---|---|---|---|
| *Arc* | Opus, Sonnet, Haiku | One distillation, at the end (86KB) | The same (Opus, Sonnet) |
| *Arc* | Gemini | Distilled at the first size note, in the middle | One distillation, at the end |
| *Arc* | GPT | Distilled at the first size note, in the middle | One distillation at the end. Then it made the whole investigation again four times, with a distillation after each: 61 responses, $2.16 |
| *Steps* | Sonnet | One distillation (42KB), between two tickets | One (44KB), between two tickets |
| *Steps* | Opus, GPT | No size note (14KB, 10KB), and no distillation. GPT made 5 or 6 before | |
| *Steps* | Gemini | One distillation (44KB). Then it invented the results: 4 of 10 tickets right | Run 1: two distillations (44KB, 46KB), 10 of 10. Run 2: one (44KB), then it invented the results: 6 of 10 |
| *Long* | Opus, Sonnet, GPT | No size note (14KB to 24KB), and no distillation. Opus and Sonnet made one before, at the end | |
| *Long* | Gemini | A size note on its first call (50KB). One distillation, after the search | |
| *Long* | Haiku, 2 runs | A size note, and no distillation | |

- Each *arc* run that ended wrote the chain correctly, also after a distillation in the middle: the notes had the six lines that mattered.
- GPT and Gemini no longer distill small amounts. With text 1 they distill at the first size note, whatever they are doing: Gemini's thinking names a goal that it has reached at that moment.
- Gemini, *steps*, 2 of 3 runs: after its first distillation, it wrote the ledger lines of the next tickets without a command, or after a command for an object that it had not seen. Its thinking reports results of commands that it did not run, and its later `distill` calls have notes on them. It did not do this in 19 distillations with the earlier guidelines. Assumed cause: it records with `edit`, which stays. After a distillation of four tickets, the context shows three edits in a row with nothing before them. Before, a summary came before each edit. Opus and Sonnet record with `bash`, which goes.
- GPT, *arc*, text 2: its notes had the whole answer, and said "Write chain.txt". Its later notes call the summary "the user's message" and "the first user-provided summary": it took the summary for a claim of the user, and the prompt said to use only `./inv` to find things out. This is the repeated check of "Findings on models", at the size of a whole investigation.

The message that brings the notes back was then changed for these two faults (`deliver.ts`). Before, it started as the summary of `/compact`: "Earlier tool calls of this conversation, with their output, were compacted into the following summary". Now it says that it is from the harness, how many calls of which tools were removed, and that a result which is not in the notes or in the conversation is not known. Tested with text 2:

| Fault | Message before | Message now |
|---|---|---|
| GPT, *arc*: makes the investigation again | 1 of 1 run | 0 of 2 |
| Gemini, *steps*: invents results | 2 of 3 runs | 0 of 3. Each had 10 of 10 tickets right, with two distillations (43KB to 47KB), each between two tickets |

- Sonnet, *arc*, one run with the message as it is now: one distillation at the end, as before.
- `/distill` with the message as it is now, Haiku, one run: the run ends at the call, the context goes from 25K to 4K tokens, and the later answer on removed facts is right.
- Haiku, *arc*, text 2, three runs: no distillation. With text 1 it made one, at the end.

## Measurements

Tested with the scan on 18 sessions of this project (504 responses, 376 `bash` calls). What `bash` commands do was found with regular expressions, so those numbers are estimates.

| Measured | Value |
|---|---|
| Bytes that the scan removes | 56%. By session: 13% to 91% |
| The same by characters, in an earlier count | 54%: results 37%, thinking 12%, arguments 5%, prose less than 0.1% |
| Bytes removed when the calls stay and only their results are replaced | 38%. By session: 9% to 84% |
| Omitted responses that have prose | 13 of 303, of 251 characters at most |
| Arguments of removable calls that stay in responses with kept calls | 0.4% |
| `bash` calls with four commands or more | 72% |
| `bash` calls that change files or the Git state | 23%, nearly all of them among other commands |

## Limits

- The notes are all that the context keeps of the removed output. A fact that the model left out is lost to it until it runs the command again. The user can still see the run in the UI.
- What a command changed (files, Git) is known to the model only through its notes. When the notes leave out a changed file, an earlier `read` of it stays in the context, out of date, and nothing shows it.
- What the model read of a file through `bash` (`cat`, `sed -n`) leaves the context, a full copy included.
- When the response with the `distill` call holds another call, it stays, and the notes are in the context two times. The guidelines ask for `distill` alone.
- A run that nobody distills stays whole.
- Only `bash` results get a size note. A model that explores with `grep`, `find` and `ls` alone does not distill unasked.

## Open

- Open: Opus 5.6 sometimes lets 100KB to 150KB of removable calls accumulate until a reminded by the user. When asked by the user, it said (paraphrased): "About 30 commands had accumulated, so its rule was met earlier and I missed it. Each turn ran only 1-4 commands and conclusions went straight to the ledger file, so no single turn looked like the moment to call it." The *steps* task shows the same with Sonnet 5.6, and three wordings of the guidelines did not change it ("A task of many small steps"). The size note stops it in the *steps* task with Sonnet. Not tested in a real session.
- Open: the two faults after a distillation, of Gemini and of GPT, did not come back with the message as it is now ("The size note"). That is two and three runs, of one task each. Not tested: which of its sentences does it, and Opus and Haiku after a distillation with this message.
- Open: with a first size note at 40KB, Opus and Sonnet no longer distill before the answer of a short task (22KB to 24KB stay).
- Open: Haiku does not follow the size note with text 2: 0 of 3 runs of the *arc* task, and 0 of 2 of the *long* task with text 1.
- Not tested: GPT on the request of `/distill`. In two runs it left nothing to remove.
- Not tested: two user messages in a row with GPT, and with any model after an aborted run. `/distill` leaves the notes immediately before the next prompt. Anthropic and Google accept it.
- Tested with hand-built branches only: `distill` beside another call in one response. No model made such a call.

## Testing a change of the texts

The scan, the delivery and the request have unit tests (`make check-pi`). The texts for the model need runs with models. `eval/` has the *steps*, *real* and *long* tasks (`tasks/`), the directory that they work on (`fixture.ts`), and two scripts. The *script* and `/distill` tasks are not there.

| Task | Prompts | Shows |
|---|---|---|
| *Script* | Numbered steps of commands, then `distill`, then an answer | Whether the model disowns its notes, or distills again |
| *Real* | An investigation with `bash`, two edits with `sed`, a line appended with `cat >>`, `distill`, then a report | The calls after the first `distill`, edits made two times, whether the report is right |
| *Long* | A search in Pi's documentation, then the *real* task without a word about `distill`. A second prompt asks for removed facts and forbids commands | Whether the model distills unasked and when, the context before and after, whether the notes have the facts |
| *Steps* | Ten tickets. Each needs two or three commands, and then a line appended to a file | Whether removable calls accumulate, or the model distills too often |
| *Arc* | One chain of twelve objects, each with a log of 8KB that must be read whole | Whether the model distills in the middle of an investigation, and what it does after a distillation at its end |
| `/distill` | A command that prints 39KB and an edit with `sed`. Then `/distill`, a question about removed facts, a second edit, `/distill` again | The run ends at the call. The last `/distill` makes no request |

`run.sh` runs one task with one model and one copy of the extension, in Pi nested in print mode, without skills and context files. `report.ts` prints each run as one line of numbers and one line of calls, such as `bb b* B D[5c 44.2KB] .`, where `*` is a size note:

```sh
E=$PWD/pi-extensions/distill
mkdir /tmp/old && for f in index scan deliver request display; do git show HEAD:pi-extensions/distill/$f.ts > /tmp/old/$f.ts; done
$E/eval/run.sh steps openrouter/anthropic/claude-sonnet-5.6:high $E /tmp/runs/steps-sonnet-new-1 &
$E/eval/run.sh steps openrouter/anthropic/claude-sonnet-5.6:high /tmp/old /tmp/runs/steps-sonnet-old-1 &
wait
node $E/eval/report.ts /tmp/runs/*
```

- For `/distill`, call Pi as `run.sh` does: several messages may follow `-p`, and a later one may be a command.
- Haiku is enough for the mechanics. A change of the guidelines needs Haiku (it seldom distills), GPT and Gemini (they distill often), and Opus and Sonnet (they let calls accumulate), with the texts before the change as a baseline.
- The differences between two runs of one model are large: in the *steps* task, Sonnet left 17KB in one run and 91KB in the next. Two runs of each show only large effects.
- Costs of a run: *steps* $0.11 to $0.27 (Sonnet), $0.16 to $0.20 (Opus), $0.24 to $0.40 (GPT), $0.58 to $0.79 (Gemini), $0.01 (Haiku). *Long* $0.06 to $0.38. *Arc* $0.17 to $0.50. The first round of 33 runs cost about $6.20, the round on the size note, 30 runs, about $8.10, and the round on the message, 12 runs, about $3.45.
- A model in a loop is the largest cost: one run of GPT cost $2.16. `run.sh` stops a run after 60 responses, or after the number that its fifth argument gives.
- Start four runs at most at one time. With fourteen, OpenRouter refused requests (error 402, "in-flight budget"), and six runs were lost. It refused one more with four.
