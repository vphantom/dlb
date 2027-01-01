# seats

A Pi extension that gives a session a *seat*, such as "AI Developer": a role with an ordered list of models. When a content filter stops a model, the session continues with the next model of the list, without the user.

- `/seat` lists the seats, their models and the bans of the session. `/seat <key>` selects a seat. `/model` with an ordinary model leaves the seat.
- `--model seat/<key>` starts Pi with a seat. A subagent gets its seat that way.
- The status line shows the seat and the model that the next request goes to: `developer(opus)`.
- `/readonly` turns read-only mode on or off, with or without a seat ("Read-only mode").
- Each session, with or without a seat, also gets two safeguards ("Tools"). Without a seat, the extension changes nothing else.

## Configuration

`~/.pi/agent/seats.json`. `seats.json` in this directory is a minimal example.

```ts
type SeatsFile = {
	default?: string;                // key of `seats`
	seats?: Record<string, {
		name: string;                // for display: "AI Developer"
		models: string[];            // keys of `models`, in order of preference
		description?: string;        // what the seat is for, in one line. Not used yet: "Planned", `delegate`
		readonly?: boolean;          // default false. true: the seat starts in read-only mode
	}>;
	models?: Record<string, {
		id: string;                  // provider/id, then an optional :level, as for --model
	}>;
};
```

- `default` is the seat of a session that starts empty: `/new`, or the start of `pi` without `--model` and `--provider`. An existing session without a seat stays without one.
- The key of a seat has letters, digits, `-` and `_` only, because it is part of the name of a model.
- An alias without a level has the level `off`. The level of the session (Shift+Tab) has no effect in a seat. It applies again when the session leaves the seat.
- `.pi/seats.json` in a trusted project adds or replaces entries of `seats` and `models`, each as a whole, and can replace `default`. It cannot remove an entry.
- An entry that is not valid gives a warning at the start of the session, and is ignored.
- A seat that is no longer in the configuration: the session continues with the model that answered last, and a message tells the user to choose a seat.

## Bans

| Cause | Ban | Next model |
|---|---|---|
| A content filter | For the session | A new turn starts at once, with the line `The previous response was lost. Continue the task.` |
| 5 temporary errors in a row: an outage, a stream that ends early | Until 12 hours after them | The next retry of Pi goes to it |
| 3 empty responses in a row | Until 12 hours after them | A new turn starts at once, with the same line |

A success of the model ends both rows. An error does not end the row of empty responses, nor the reverse.

A response was stopped by a filter in two cases:

- A part of its `rawStopReason`, split at the dots, is `content_filter`, `refusal`, `sensitive`, or a finish reason of Google for a filter: `SAFETY`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`, `RECITATION`, `MODEL_ARMOR`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION`. Upper and lower case are the same. This is the reason as the provider gave it.
- An API of Google blocked the prompt: the response is an error with `prompt blocked: ` in its message, and has no `rawStopReason`.

An empty response is a success without text and without a tool call, and without a filter in its `rawStopReason`. The same model gets a new turn, with the line of the table. The third empty response in a row bans the model.

A ban applies to the physical model, in all seats and for all aliases. When only 12-hour bans leave no model, they are ignored: the models are tried again, in order. The run ends in these cases:

- Filters leave no model.
- A model that is tried again in spite of its 12-hour ban gives an empty response.
- The stopped response is from a model that is not in the seat, because no ban can then change the next model.

Pi waits before each retry: 2 seconds, then twice as long each time, up to 60 seconds. The fifth error thus comes after about 30 seconds, and the next model gets the request after about 1 minute. `retry` in `~/.pi/agent/settings.json` sets the first wait (`baseDelayMs`), the longest wait (`maxAgentDelayMs`) and the number of retries (`maxRetries`). The factor 2 is fixed.

By default Pi stops after 3 retries, thus 14 seconds and 4 errors: the run ends before a ban. The errors of the next run continue the row. For a run without the user, set at least 5 retries. `"retry": { "maxRetries": 20 }` survives an outage of about 15 minutes, and gives 5 attempts to each of 4 models.

## Read-only mode

For sessions where the model explores and discusses, and changes nothing. `/readonly` toggles the mode, `/readonly on` and `/readonly off` set it, and `/ro` is an alias.

- The mode removes the tools `bash`, `powershell`, `edit` and `write`, and adds `grep`, `find` and `ls`. The other tools stay, also those of other extensions. A section of the system prompt tells the model.
- The footer shows `READONLY`. Each change is a line in the transcript.
- The selection of a seat sets the mode to the `readonly` of the seat: `/seat`, `/model`, the default seat, or `--model seat/<key>` for a session that starts empty. `/readonly` changes it after that. To select again the seat that the session already has changes nothing.
- An ordinary model keeps the mode as it is.
- The mode follows the branch: a session that is resumed, a fork and `/tree` have the mode that the branch recorded. `--model seat/<key>` on an existing session thus does not change the mode.

The mode is for conversation, and not for security: `spi` is the sandbox.

## Tools

- The tools that run commands or change files (`bash`, `powershell`, `edit`, `write`) run one at a time: when a response calls one of them, all its calls run in order, each to its end before the next one starts. A response that only reads stays parallel.
- `bash` and `powershell` have a default timeout of 300 seconds. The model sees it in the description of the parameter, and can give another value for each call.
- The extension makes no tool active: `--tools`, `defaultTools` and the other options of Pi work as before.

Limit: a command that continues in the background can still change files during the next calls.

## Decisions

| Decision | Reason |
|---|---|
| `readonly` is a property of a seat, and `/readonly` changes the mode after the selection | A judge seat is read-only for the user and for a caller, from one line of configuration |
| A seat without `readonly` turns the mode off when it is selected | The mode after a selection depends on the seat only, and not on what came before |
| A resumed session has the mode of its entries, and not that of its seat | The user can have changed it with `/readonly` |
| The safeguards of the tools are in this extension, and not in one of their own | Only one extension can replace a tool. The change detector and the protected paths (PI_WIP.md) must act around the same `bash` call, and the second gets its list from `delegate` |
| Changes to files run one at a time | In a parallel batch, Pi prepares all calls before it runs the first one. The state of the files before and after a call would then include the work of the others |
| The default timeout is a constant | The model can give another value for each call |
| Our own description of `timeout`, and not a change to the text in Pi's schema object | That object is internal to Pi: another wording in a new version would stop the whole extension, and with it the fallback models |
| A seat is a virtual model of Pi, and Pi stores the selection | Resume, forks, `/tree`, `--model` and the footer work without code of ours |
| Bans are computed from the responses on the branch, and not stored | They survive a change of seat or of configuration. A return with `/tree` to a point before the filter lifts the ban, because the content that caused it is gone |
| `stopReason` and `errorMessage` do not tell a filter | OpenRouter can report success with `native_finish_reason: refusal`. The message of a refusal is free text of the provider, which can look like a temporary error. The exception is a prompt that Google blocked: Pi gives no `rawStopReason`, and the message is Pi's own text |
| An empty response counts as a failure, and not as a filter | A filter can act before the first token, but an empty response can also be a temporary failure: OpenRouter reports one of Gemini as a success (Read). 2 more attempts cost little. None of about 730 real responses was empty without a filter |
| The continuation has a guard against a repetition without an end | Without it, a response that no ban can match, or the last model of a seat, gets the same request again for ever |
| The system prompt of each request names the model that the request goes to | Pi names the seat there. Its source says that some models reason far less when the prompt does not name them (Read). The text is the same for all requests to one model, so the cache is kept |
| The model is named for each request, and not in `before_agent_start` | A retry of Pi, and the continuation after a filter, stay in the same run (Tested) |
| The status line names the model of the next request | Pi's footer shows the key of the seat, then after an arrow the model of the last response, and an extension can only replace the footer as a whole |
| Only errors that Pi retries count | "Not enough credits" would otherwise ban every model |
| 5 errors ban, and not 3 | 3 errors come in 6 seconds. A ban for 12 hours after so short an outage costs the preferred model for the night, and the cache |
| 3 empty responses ban, and not 5 | Each one costs a full request, with no wait before it |
| The ban is for 12 hours | A run in the night does not try the model again. A session that the user continues after some days does |
| `route` does not return `previous`, as Pi's documentation advises | After a filter that Pi takes for a success, that is the banned model. The first allowed model is the same from one request to the next, so the cache is kept |
| The line after a filter does not say "where you left off" | The next model does not see the partial response of an error |
| A failed compaction bans no model | Its response is not on the branch. Each compaction tries the models in turn |
| A compaction retries a temporary error with the same model, as Pi's settings tell | Stock Pi does the same. Without it, a short outage cancels the compaction, and the run stops until the user acts. With `maxRetries: 20`, an outage holds each model for about 15 minutes |
| A filter stops the retries of a compaction | The message of a refusal can look like a temporary error. Pi would repeat the refused request (Tested) |
| A compaction whose summary is empty fails | Pi would replace the history with the empty summary |
| When no model can make the summary, the compaction is cancelled | Pi's own attempt would go to the same models, without the check for an empty summary |

## Findings

Tested with Pi 1.12.0 and the stub, or **Read** in its source. What Pi makes of a filter:

| API | From the provider | `rawStopReason` | `stopReason` | `errorMessage` | |
|---|---|---|---|---|---|
| `anthropic-messages` | Stop reason `refusal` | `refusal` | `error` | The provider's explanation, or `The model refused to complete the request` | Tested |
| `anthropic-messages` | Stop reason `sensitive` | `sensitive` | `error` | `Provider stopped with: sensitive` | Read |
| `openai-completions` | `finish_reason: content_filter` | `content_filter` | `error` | `Provider finish_reason: content_filter` | Tested |
| `openai-completions` | The same, with `native_finish_reason: refusal` | `content_filter.refusal` | `error` | The same, with `(native_finish_reason: refusal)` | Tested |
| `openai-completions` | `finish_reason: stop`, with `native_finish_reason: refusal` (Assumed: OpenRouter can send this) | `stop.refusal` | `stop` | None | Tested |
| `openai-completions` | `finish_reason: stop`, with `native_finish_reason: SAFETY` (Assumed: OpenRouter passes on the finish reason of Google) | `stop.SAFETY` | `stop` | None | Tested |
| `google-generative-ai`, `google-vertex` | A finish reason for a filter, such as `SAFETY` | `SAFETY` | `error` | `Provider stopped with: SAFETY` | Read |
| `google-generative-ai`, `google-vertex` | A block reason for the prompt, and no response | None | `error` | `Google prompt blocked: ` or `Google Vertex prompt blocked: `, then the block reason | Read |

- In the two cases with the `stopReason` `stop`, Pi without this extension shows nothing at all, and `pi -p` exits with the code 0.
- Open: how OpenRouter reports a prompt that Gemini blocked. A filter reason in `finish_reason` or in `native_finish_reason` is found. An error without one counts as a failure if Pi retries it, and otherwise ends the run.
- Other finish reasons of Google, such as `OTHER` and `MALFORMED_FUNCTION_CALL`, are errors that are not filters. OpenRouter with `finish_reason: stop`, `native_finish_reason: MALFORMED_RESPONSE` and no content: Pi makes it an error that it retries (Read).
- Pi uses `anthropic-messages` for the Claude models of OpenRouter, and `openai-completions` for the others (Read). The same filter can thus be `refusal` in Pi and `content_filter` in another tool.
- Pi retries an error only when its message looks temporary. An explanation of a refusal that holds a word such as "overloaded" does: Pi then repeats the refused request 3 times.
- With Aider, the user saw a stream that ends early, often during the thinking, then empty responses. Pi retries the first, and the filter of the retry bans the model.
- The next request does not hold a response that ended with an error. It keeps the tool calls and results that were complete before. After `stop.refusal`, the partial text stays.
- Real models of Anthropic, Google and OpenAI continue after a tool call of each other, in all 6 directions, with a filter that a handler faked. Pi does not send the thinking of another model (Read).
- `pi.sendMessage` with `triggerTurn`, called in `agent_end`, continues the same run: `pi -p` waits for it, and `before_agent_start` does not occur.

## Limits

- No real content filter was observed in Pi. The tests use `stub.ts`, which stands in for OpenRouter. `node pi-extensions/seats/stub.ts` prints how to see a filter in the terminal.
- When a session with a seat of `.pi/seats.json` is resumed, Pi first warns that it cannot restore the model. The seat is then selected: a project's file can be read only after Pi has checked its trust.
- The summary of a branch that `/tree` leaves has no fallback.
- When the run ends after a response that Pi takes for a success (an empty response, or a filter with the `stopReason` `stop`), `pi -p` exits with the code 0. The warning `No model is left for the seat` is on stderr.
- The sentence that names the model in the system prompt is a copy of Pi's wording, which Pi does not export.
- Virtual models are an experimental feature of Pi.

## Files

| File | Content |
|---|---|
| `seats.json` | A minimal example of the configuration |
| `config.ts` | Reads the configuration |
| `bans.ts` | Finds the bans in the responses of a branch |
| `selection.ts` | The selection of a seat, its fallback models, the status line, `/seat` |
| `readonly.ts` | Read-only mode, `/readonly`, `/ro` |
| `tools.ts` | The tools that run one at a time, and the default timeout |
| `settings.ts` | Reads the settings of Pi |
| `index.ts` | Connects them to Pi, with the order of the steps at the start of a session |
| `stub.ts` | The stand-in for OpenRouter |
| `index.test.ts` | Runs the installed Pi against it |

## Planned: subagents

Nothing of this section is written. It is the specification of the next work, and it replaces `pi-director.md`. The workflow of a director is not part of it: PI_WIP.md, "Director workflow", has it, as a prompt template.

Labels:

- A decision is **settled**, **proposed** or **open**.
- A finding is **Tested**, **Read** or **Assumed**. Pi is 1.12.0, and paths are relative to its install directory. Tests ran inside `spi`, with `openrouter/anthropic/claude-haiku-5.5`.

### Decisions

| | Status | Decision | Reason |
|---|---|---|---|
| P1 | Settled | One extension, `seats`, has the seats, the read-only mode and the subagents | They share `seats.json`. Only one extension then calls `pi.setActiveTools` |
| P2 | Settled | A subagent is a session with a seat: `pi --model seat/<key>`. A seat has no prompt of its own: the brief stands alone. One text of the extension, in the system prompt of each subagent, tells it who the caller is and how to report | A seat already has the models and the mode. All runs of a subagent then get the same options, which the cache needs ("Sessions of subagents") |
| P3 | Settled | The extension has no workflow: two tools, and the prompting that goes with them | A director with developers, and a developer that asks a judge, must both be possible |
| P4 | Settled | A subagent does not get `delegate` and `resume`. The limit is the constant `MAX_DEPTH` | No need for one more level was seen. The constant permits it later |
| P5 | Settled | Read-only mode adds a `git` tool for some subcommands | A judge needs the diff and the history, and must not run commands |
| P6 | Settled | `delegate` and `resume` are active in each session that can delegate, when the configuration has a seat | An ordinary session can delegate. A command that activates them later changes the set of tools, which reads nothing from the cache |
| P8 | Settled | Each seat has caps on turns and on cost, with defaults. A session applies the caps of its seat to itself, the session of the user also ("Caps") | A model can go into a loop, and in a run without the user nobody presses Esc. Pi has no cap |

Rejected:

| Option | Why not |
|---|---|
| A `commit` tool | `bash` does it: `git commit`, in a clone (spi.md). The tool adds a declaration to each session |
| `/director`, a command that activates the tools, with the rules of the director as their `promptGuidelines` | The rules are a workflow (P3). They go in a prompt template |
| Role files with a front matter: `model`, `tools`, `max_cost`, and a prompt | `seats.json` has the seats (P2) |
| A list of tools for each seat | `readonly` is sufficient for the seats that we know: director, developer, judge |
| A judge with `bash`, and a rule in its prompt | Nothing then prevents that it runs the tests or changes files |

### Configuration

Three fields to add to the `SeatsFile` of "Configuration" above, whose other fields stay:

```ts
type SeatsFile = {
	// ...
	burst?: number;                  // default 0.5: the part of the caps that a session gets after its first stop
	seats?: Record<string, {
		// ...
		max_turns?: number;          // default 100
		max_cost?: number;           // dollars, default 10
	}>;
};
```

A cap that is absent has its default. Nothing in the configuration removes a cap: a large value does the same.

### Read-only mode

Changes to the mode:

- The mode adds the `git` tool to `grep`, `find` and `ls`.
- Settled: read-only mode goes down to the subagents. A run of a subagent is read-only when its seat is read-only, or when the caller is in read-only mode at the call. `delegate` and `resume` refuse no seat. Reason: a read-only session can then ask any seat for an analysis or a plan, and nothing below a read-only session can change a file.
  - The rule applies to each run. When the mode of the caller changed since the last run, the subagent gets another set of tools on `resume`, and reads nothing from the cache.
  - The note in the system prompt of such a subagent says that the caller is read-only. The first line of the result says that the run was read-only because of the caller.

### The `git` tool

```ts
type Git = { args: string }; // "diff --stat HEAD~3 -- src/"

const SUBCOMMANDS = ["blame", "diff", "grep", "log", "ls-files", "show", "status"];
```

1. The tool is registered with `defaultActive: false`. Only read-only mode enables it: with `bash`, a session needs no second way to run git.
2. The extension splits `args` into words as a shell does for quotes and backslashes, with no expansion. Git matches a `*` of a pathspec itself.
3. It refuses a word that has one of `; | & < > $ ( )` or a backtick outside quotes. The message says that there is no shell. These characters could run nothing (item 6): the refusal is clearer for the model than an error of git.
4. It refuses a first word that is not in `SUBCOMMANDS`. The global options of git, such as `-c` and `-C`, come before the subcommand, and are thus not possible.
5. It refuses a word that starts with `--output`. Tested (git 2.51.3): `git diff --output=<file>` and `git log -p --output=<file>` write the file, and git refuses the abbreviations, such as `--out=`.
   - For `grep`, it also refuses a word that starts with `--op`, and a word that starts with one `-` and has an `O`. Tested (git 2.51.3): `-O<command>`, `-nO<command>`, `--open-files-in-pager=<command>`, `--open=<command>` and `--op=<command>` all run the command, and `--o=` is ambiguous for git. A rule on the word `pager` is thus not sufficient. The rule also refuses `-eFOO`: the pattern must then be a word of its own.
6. It runs `git --no-pager --no-optional-locks <words>` in the working directory, with `pi.exec`, thus without a shell.
7. The result is the output, truncated as Pi's tools do (Read: Pi exports `truncateHead`). An exit code other than 0 gives an error result, with stderr.

Settled: the list of `SUBCOMMANDS`. Not in it: the subcommands that can write, such as `branch`, `tag` and `stash`.

Limit: git runs the commands that its configuration names, such as `diff.external` and `core.fsmonitor`. The mode is for conversation, and not for security: `spi` is the sandbox.

### Subagents

```ts
// The parameters of the two tools.
type Tools = {
	// Starts a fresh subagent with a seat, and returns when its run ends.
	delegate: { seat: string; brief: string };
	// Continues an earlier subagent of this session, with an answer or a critique.
	resume: { agent: number; message: string };
};

// The last message of a subagent starts with "STATUS: " and one of these. LIMIT: "Caps".
type Status = "DONE" | "QUESTIONS" | "BLOCKED" | "LIMIT";

// A session can delegate when its depth is less than MAX_DEPTH. The session of the user has the depth 0.
const MAX_DEPTH = 1;
```

- The tools have `executionMode: "sequential"`: nothing runs in parallel.
- One tool per action, and no optional parameter, because mixed shapes lead to invalid calls (pi-editor.md, section 2, "Arguments").
- The description of `delegate` lists the seats: the key, the name, the `description`, and whether the seat is read-only. The brief stands alone, because the subagent knows nothing of the conversation.
- The extension keeps no state: the sessions of the subagents are files.
- In a session with a depth above 0, the extension adds a section to the system prompt, as read-only mode does. To be worded. It says: the task comes from another model, which sees only the last message. That message starts with the status. When the brief is not clear or contradicts the code, stop and ask, without a guess.

#### A run

One call of `delegate` or `resume`:

1. The session of the subagent is `<id>` in `<dir>`. `<dir>` is `subagents/` under the session directory of the caller. `<id>` is the session ID of the caller and a number, which is how the caller knows a subagent. `delegate` counts the number from the files present. `resume` gets it as `agent`, and reads the seat from the last `model_change` entry of the session file.
2. The child starts in the working directory of the caller: `pi --mode json -p --session-dir <dir> --session-id <id> --model seat/<key> <message>`. Its environment has the depth of the caller plus 1, and tells whether the caller is in read-only mode. The default seat does not apply to it, because of `--model`.
3. The extension reads the events of the child until `agent_settled`. After a filter, the run continues in the same process: the caller gets the stopped response and an `agent_end`, then the continuation and another `agent_end`, then one `agent_settled`.
4. From the events, the extension keeps the last assistant text, adds up the usage, and shows one status line: the seat, the turns, the cost and the latest tool call.
5. Esc stops the child with SIGTERM. Its session stays, and can be continued.
6. When filters leave no model, the child exits with the code 1 and has the error on stderr. When its last response is one that Pi takes for a success, the code is 0: the extension must also look for `No model is left for the seat` on stderr ("Limits").
7. When the run ends, the usage is recorded with `pi.appendUsage`.
8. The tool returns the result below.

A run needs `retry.maxRetries` of 5 or more in Pi's settings: with fewer, it ends before the errors ban a model ("Bans").

#### The result

In this order:

1. A line with the number of the subagent, its seat and the model that answered, the turns and the cost of the run, and the size of the context of the subagent. The size tells the caller when a fresh subagent is the better choice.
2. How the run ended when it did not end normally: an abort, an error, no model left, a cap. It says whether the session can be continued. For a cap: which one, the counts, and the turns and the cost that a `resume` permits.
3. For a run that is not read-only: the summary line of `git diff --stat HEAD` and the untracked files.
4. The last message of the subagent, in full, capped at 50KB. A message without a status is returned as it is. The extension shows the status in its display and does not act on it.

The caller keeps nothing else of a subagent. What it reads to review the work is its own choice, and is where its tokens go.

### Caps

Settled (P8).

A session counts from its branch, with no other state:

- Turns: its responses.
- Cost: the cost of its responses. The runs of its subagents do not count: each subagent has its own caps.
- The count starts at the last reset entry, or at the start of the session.

The caps are those of the seat that the session has. A session without a seat has none. Below, `cap` is `max_turns` or `max_cost`, and a count is "at" a cap when it is equal or more.

| Count when the run starts | The run stops when a count is at | After the stop |
|---|---|---|
| Below both caps | `cap` | The next run continues |
| At a cap | `cap * (1 + burst)` | The session waits for the user. The next run is refused, until a reset |
| At `cap * (1 + burst)` | At once | |

A stop:

1. At the end of the turn, the extension sends a steering message (Read: `pi.sendMessage` with `deliverAs: "steer"` is delivered before the next request). To be worded. It says: a limit of this session is reached. Stop now. Report what is done, what is left, and how near the goal is, in a last message that starts with `STATUS: LIMIT`.
2. After `GRACE_TURNS` more turns, 2, the extension ends the run (Read: `ctx.abort()`).

Who lets the session continue:

| Session | After the first stop | After the second stop |
|---|---|---|
| A subagent | The caller, with `resume`. It decides from the report, the work tree and the counts in the result | The user only. The result of `resume` says so, and ends the run of the caller (Read: `terminate: true` in the result of a tool, `docs/extensions.md`, "Early termination"). The user then resets, or tells the caller to use a fresh subagent. A later `resume` without a reset is refused, and does not end the run |
| The session of the user | The user, with the next prompt | The user, with `/budget reset` |

The run of the caller ends at the second stop because the caller must not go around the cap: a fresh subagent on the same task is the decision of the user. After the first stop, the caller can choose a fresh subagent, which is sometimes correct.

`/budget` shows the counts and the caps. `/budget reset` gives the full caps again to the session and to all its subagents. A model cannot run a command.

1. The command records a reset entry in the session.
2. `resume` finds the last result of that subagent on the branch of the caller. When a reset entry comes after it, the child gets the order to reset in its environment, and records a reset entry of its own.
3. The subagents of that child are reset in the same way, when it resumes them.

Limits:

- A caller in a loop of `delegate` calls spends its turns, and not its cost: 100 turns can start 100 subagents. The spending limit of the API key is the last stop.
- A model without a price in Pi has a cost of 0: only `max_turns` then applies.

Settled: the defaults are 100 turns, 10 dollars and a `burst` of 0.5, and the user sets the caps of each seat in the configuration. Tested, on the 28 sessions of this project, all with the user: the most turns in a session is 82 (median 30), and the most after one prompt is 34. The cost of a turn has a median of 0.14 dollars and a maximum of 0.36, so the cost cap stops a frontier model first, after 30 to 70 turns. The turn cap is for a model with a low price. 6 sessions cost more than 10 dollars, and 1 more than 15.

### Findings

#### Pi's example extension

`examples/extensions/subagent/` (`README.md`, `index.ts`, `agents.ts`), 1,258 lines. This extension must stay much smaller.

- Read: a subagent is a child process, `pi --mode json -p --no-session`, with `--model`, `--thinking`, `--tools` and `--append-system-prompt` (`index.ts`, `runSingleAgent`, `getPiInvocation`). It cannot be resumed.
- Read: the events of the child arrive as JSON lines on its stdout. The `message_end` events carry the messages, and the usage of each response (`docs/json.md`).
- Read: the calling model gets the last assistant text only, capped at 50KB.
- Read: Esc aborts the `signal` of the tool, and the example then sends SIGTERM to the child.
- Read: most of the code serves the parallel and chain modes, and the display.

#### Sessions of subagents

- Tested: `--session-id <id>` works with `-p --mode json`. The first run creates the session, with a warning on stderr, and a later run with the same ID continues it.
- Tested: the options of a later run, against those of the first:

  | Later run | Effect |
  |---|---|
  | The same options | The whole context is read from the cache (11,878 tokens read, 18 written) |
  | Without `--model` and `--tools` | The session keeps its own |
  | Without `--append-system-prompt` | The appended text is lost |
  | With another `--tools` | Nothing is read from the cache |

- Tested: the session file of a session with a seat has a `model_change` entry with the provider `seat` and the key of the seat as `modelId`, as `selection.ts` already reads from its own session.
- Tested: `--session-dir` accepts a subdirectory of the directory that `spi` gives Pi for its sessions, which is writable. Read: `--continue` and the session picker do not look into subdirectories (`findMostRecentSession` and `listSessionsFromDir` in `dist/core/session-manager.js`), so the sessions of subagents stay out of the user's way.
- Tested: a child killed with SIGTERM while its `bash` tool was running leaves a session that continues normally, from the cache.
- Tested: a child started from inside `spi` runs inside the sandbox and loads the user's extensions. Starting it takes under 2 seconds.
- Read: `pi --session <path>` opens a session file in the terminal UI. The user can read what a subagent did, or take it over.

#### Tools and commands

- Read: the tool calls of one response run concurrently, unless the tool sets `executionMode: "sequential"` (`docs/extensions.md`, "Custom Tools").
- Read: a tool registered with `defaultActive: false` is not declared to the model until `pi.setActiveTools()` names it. Its `promptGuidelines` are in the system prompt only while it is active. Pi records tool changes in the session.
- Read: `pi.appendUsage({kind: "subagent", provider, model, usage, note})` adds usage to the totals of the session without touching the context.
- Read: `pi.exec(command, args, {signal, timeout, cwd})` runs a command without a shell.
- Read: Pi has no option that caps the cost or the turns of a run.

#### The cache of the caller

- Read: Pi keeps a prompt cache warm while a run is active, and for up to 30 minutes after it (`cacheWarming`, default `idle`, `docs/settings.md`), but only for a model that declares the lifetime of its cache (`promptCache`, `docs/models.md`, "Prompt Cache Lifetimes").
- Tested: none of the models in `~/.pi/agent/models-store.json` declares one. Without a `modelOverrides` entry such as `"promptCache": {"short": 300}` for the model of the caller, its cache expires while a subagent runs for more than 5 minutes, and its next request pays for its whole context.
- Assumed: warming goes on while a tool runs, which is where the caller waits.

### Open

- Protected paths, which add `protect` to `delegate`: after this work, with the change detector (PI_WIP.md, "Change detector and protected paths").

### To verify during development

1. Read-only mode in a child: on each `resume`, the mode is that of the seat or of the caller, also when the entries of the session say the opposite.
2. A child that starts with `--model seat/<key>` records the `model_change` entry. On `resume` with the same `--model`, the bans of its branch apply.
3. A seat of `.pi/seats.json` as `--model seat/<key>` in a child: the seat is registered only at `session_start` ("Limits").
4. A run stopped by Esc, then `resume`: the subagent continues, and the caller is told what happened.
5. Two `delegate` calls in one response run one after the other.
6. GPT and Gemini as subagents: the events, the status line, and the cache on `resume`.
7. A `resume` after the cache of the subagent expired: its cost, against a fresh subagent with the critique.
8. Cache warming while `delegate` runs, once the model declares `promptCache`: the first request of the caller after a 20-minute run reads from the cache.
9. The description of `delegate` when the seats of a project are known only at `session_start`.
10. A stop at a cap in print mode: the steering message at the end of a turn, then `ctx.abort()`. The caller must get the last message and `agent_settled`, and must know which of the two stops it was.
11. How a session refuses a run at once, in print mode and for a prompt of the user (Read: an `input` handler can handle the input), and what the caller then sees.
12. `terminate: true` in the result of `resume`: the caller gets no request after it. Pi applies it only when each result of the response has it.

### Left to write during development

- The section of the system prompt of a subagent.
- The descriptions of the three tools and of their parameters, and the messages of the refusals of `git`.
- The first line of a result, and the texts for a run that was stopped.
- The steering message of a stop at a cap.

### Later, maybe

- The cost of the subagents in the cost of the caller: the cap of a director then limits a night. Not now: a director with 12 steps of 10 dollars would need a cap of 150 dollars.

- `check`: a parameter of `delegate` and `resume`, a shell command such as `make check-pi`, that the extension runs after the run. The result then has its exit code and, on failure, the start and the end of its output. Not in the first version: the caller runs the command with `bash` (P3). Reason to add it: models over-report success (DLB_BRAINSTORM.md, Q16), and this is the one fact about the work that costs the caller no request.
- Calls in parallel to read-only seats: they change nothing.
- Files in the first message of a subagent: `delegate` takes a list of paths, whole or with line ranges, and includes their content. The subagent then starts without a round of `read` calls.

### Order of work

1. `delegate` and `resume`: the child, its events, the last message, Esc, the session files, the depth, the section of the system prompt.
2. The result: the usage and `pi.appendUsage`, the work tree, the status line.
3. The caps, and `/budget`.
4. The `git` tool.

Tests are as for the fallback: `index.test.ts` runs the installed Pi in print mode against `stub.ts`. Haiku is sufficient for the mechanics with a real model.
