# seats

A Pi extension that gives a session a *seat*, such as "AI Developer": a role with an ordered list of models. When a content filter stops a model, the session continues with the next model of the list, without the user.

- `/seat` lists the seats, their models and the bans of the session. `/seat <key>` selects a seat. `/model` with an ordinary model leaves the seat.
- `--model seat/<key>` starts Pi with a seat. A subagent gets its seat that way.
- The status line shows the seat and the model that the next request goes to: `developer(opus)`.
- Without a seat, the extension changes nothing.

## Configuration

`~/.pi/agent/seats.json`. `seats.json` in this directory is a minimal example.

```ts
type SeatsFile = {
	default?: string;                // key of `seats`
	seats?: Record<string, {
		name: string;                // for display: "AI Developer"
		models: string[];            // keys of `models`, in order of preference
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

## Decisions

| Decision | Reason |
|---|---|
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
| `index.ts` | Connects them to Pi |
| `stub.ts` | The stand-in for OpenRouter |
| `index.test.ts` | Runs the installed Pi against it |
