# pi-editor (work in progress)

A Pi extension that replaces the stock `edit` and `write` tools, to bring what a tool call allows of dlb's edit behaviour (DLB_SPECIFICATION.md, section 6) to Pi. It builds on pi-reader (pi-reader.md) and is developed after it.

Status: nothing is written. No finding below was run.

Labels:

- A decision is **settled** unless it is marked **proposed** or **open**. Sections 4 and 5 are open.
- A finding is **Tested**, **Read** or **Assumed**, as in pi-reader.md. Pi is 1.12.0, and paths are relative to its install directory.

## Pending changes

Proposed: the user has not reviewed them. The spec is on hold (PI_WIP.md, "Direction"). They are applied when the work on it starts again.

| Where | Change |
|---|---|
| "`edit`: the result" | A call with refused edits has `isError`, and part of it is in the file. pi-distill must then keep it: its rule for a failed `edit` reads `details.outcomes` |
| Section 1, "Rejected", and "Pruning" | The rule on full copies: pi-reader.md, "Pending changes" |

## 1. Goals

1. Elision in `edit`: a long range is replaced without being quoted.
2. Each edit of a call is applied or refused by itself, and the result reports every edit, one line each, in order.
3. Line counts in the result of every applied edit and of every `write`.
4. Pruning: a successful `write` prunes the earlier instances of its path, as a full copy does in pi-reader.

Rejected:

| Option | Why not |
|---|---|
| Another edit format | Edits stay JSON tool calls that find text by its content. Hashline was ruled out for dlb, because a few quoted lines protect against a file that changed and against wrong line numbers or hashes. A text-block format would mean taking edits out of tool calls, which Pi is built around |
| Rewriting the arguments of earlier `edit` and `write` calls, which `context_edit` can do | A stub sits where the model's own output was, and a mid-tier model may take it for what it wrote. Ruling that out would need tests on every model |
| Pruning on `edit` | An earlier read plus the edits is the only picture the model has of the file |
| Holding the accepted edits of a call, unwritten, until its refused ones are corrected | What the model was told would then be nowhere on disk: a test or a read between the two calls meets the old file. When the next call leaves out an edit, nothing tells whether the model gave it up or took it for done. And held edits need an expiry, which either applies them long after or loses them silently |

## 2. What we know about Pi

### The stock `edit` tool

Read, in `dist/core/tools/edit.js` and `edit-diff.js`:

- Parameters: `{path, edits: [{oldText, newText}]}`. One file per call.
- Each `oldText` is searched as a substring of the file, which need not start or end at a line boundary. It must be found exactly once.
- Matching is exact first. Failing that, both sides are normalised: trailing whitespace removed from each line, typographic quotes, dashes and spaces replaced by their ASCII forms, NFKC. When any edit of a call needs this pass, every line touched by the call is written back in its normalised form.
- All edits are matched against the file as it is before the call, and must not overlap.
- All or nothing: one edit that is not found, not unique, empty or overlapping fails the call, and nothing is written. A call that changes nothing fails too.
- Line endings are normalised to LF for matching and restored when writing. A BOM is set aside and restored.
- The model receives `Successfully replaced N block(s) in <path>.` The diff goes to `details` (`{diff, patch, firstChangedLine}`), which only the UI reads.
- `prepareArguments` repairs known mistakes: `edits` sent as a JSON string, a single edit object in place of the array, and `oldText`/`newText` at the top level.
- The file is read, changed and written inside `withFileMutationQueue`, which runs the calls on one file one after the other. Calls of one response otherwise run concurrently.

### The stock `write` tool

Read, in `dist/core/tools/write.js`:

- Parameters: `{path, content}`. It creates the parent directories, and creates or overwrites the file.
- The model receives `Successfully wrote to <path>`. `details` is undefined.

### How a tool is presented to the model

Read (`docs/extensions.md`, "Custom Tools"):

- `description` and the `description` of each parameter are sent with the tool's declaration.
- `promptSnippet` is the tool's line in the `<tools>` section of the system prompt.
- `promptGuidelines` are bullets added to the `<rules>` section. They are not grouped by tool, so each one must name its tool.
- An override inherits neither `promptSnippet` nor `promptGuidelines`.

### What an override can use

- Read: exported by the package: `createEditToolDefinition`, `createWriteToolDefinition`, `withFileMutationQueue`, `generateDiffString`, `generateUnifiedPatch`, `renderDiff`.
- Read: not exported, and the package's `exports` map closes other paths: the matching and applying functions of `edit-diff.js` (`fuzzyFindText`, `applyEditsToNormalizedContent`, `applyReplacementsToOriginal`, `generateEditDiff`).
- Read: a call to `withFileMutationQueue` made inside another for the same file waits for it forever. Our `edit` cannot hold the queue and delegate to the stock tool, which takes it too.
- Consequence: `edit` is written anew, and the matching rules are ported from `edit-diff.js`. `write` can delegate.

### Arguments

- Read: both stock tools ask for constrained sampling, `{type: "json_schema", strict: "prefer"}`. In strict mode an optional property becomes required and nullable (`makeJsonSchemaNodeStrict` in pi-ai's `dist/api/constrained-sampling.js`): the model must write it, as a value or as `null`.
- Read: whether strict mode applies depends on the API and on the model's `compat` settings. `anthropic-messages` uses it only when `compat.supportsStrictTools` is set, and the OpenAI APIs mostly use it by default. Both cases will be met.
- Read: before validation, Pi drops a `null` given for an optional property that does not accept it (pi-schema's `dist/coerce.js`).
- Read (CHANGELOG, #2639): the stock tool made `edits[]` its only shape because "mixed single-edit and multi-edit modes caused repeated invalid tool calls and retries". One shape is safer than two.
- Read (CHANGELOG, #6278): the stock schema lets through extra fields that models invent in an edit.

### Results

- Read: a tool reports a failure by throwing, or by returning `isError: true`. The returned form keeps `details`.
- Read: the stock `renderCall` of `edit` computes a preview of the diff from the arguments, with the stock rules (`dist/core/tools/renderers/edit.js`). It would show an edit with `oldTextEnd` as replacing `oldText` only, and a call with one failing edit as failed altogether.

## 3. Design

### Declarations

The names are proposed, but for the parameters of `edit`.

```ts
// The parameters of `edit`. The properties of an edit are in this order,
// so that the model decides on elision before it writes the new text.
type EditParams = {
  path: string;
  edits: {
    oldText: string;
    oldTextEnd: string | null; // Required. null: no elision.
    newText: string;
  }[];
};

// The line counts of an edit that is in the file. `from` and `to` are line numbers in the file after the call.
type Lines = { removed: number; added: number; from: number; to: number };

// Why an edit was refused ("`edit`: applying").
type Refusal = "empty" | "not found" | "not unique" | "overlap" | "no change" | "inserted before";

// What became of one edit of a call.
type Outcome =
  | { kind: "applied"; lines: Lines } // Its range was found by matching.
  | { kind: "corrected"; lines: Lines } // Its range came from the memory: it replaced what an earlier call put there.
  | { kind: "skipped" } // An earlier call applied it.
  | { kind: "refused"; refusal: Refusal };

// The `details` of an `edit` result. Pi's exported EditToolDetails is {diff, patch, firstChangedLine?}:
// here, of what was applied.
type EditDetails = EditToolDetails & { outcomes: Outcome[] };

// The memory of one path: the edits that the extension applied to the file.
type Memory = {
  hash: string; // Of the file as the extension wrote it.
  edits: {
    oldText: string;
    oldTextEnd: string | null;
    newText: string;
    range: [start: number, end: number]; // What newText now occupies in the file.
  }[];
};
```

The `details` of a `write` result carry the resolved path and the kind `write`, as an `Instance` of pi-reader.md does, for the pruning.

### `edit`: parameters

- `oldTextEnd` is required, and is a string or `null`. Every edit then has the same shape with every provider, which is the shape strict mode would give an optional property anyway. The model states its choice in each edit, and nothing rests on Pi dropping a `null`.
- With `oldTextEnd` at `null`, the range to replace is the match of `oldText`, as in the stock tool.
- Otherwise, the range runs from the start of the match of `oldText` to the end of the match of `oldTextEnd`, and includes everything between them.
- `newText` replaces the whole range. With elision, it therefore holds whatever must remain of the two ends.
- `prepareArguments` keeps the three repairs of the stock tool, and adds two: a missing `oldTextEnd` becomes `null`, and so does an empty one.
- Extra fields in an edit are let through, as in the stock tool.
- Constrained sampling is requested as the stock tool does.

The model then has three ways to change a file: `write` for a new file or a complete rewrite, `edit` with the range quoted in full, and `edit` with elision.

### `edit`: matching

- The stock rules, ported: substring search, exact first and normalised second, LF normalisation, BOM.
- `oldText` must be found once in the file.
- `oldTextEnd` must be found once in the text that follows the match of `oldText`. Occurrences before that point do not count.
- Every edit is matched against the file as it is when the call starts. Two `edit` calls on one file in one response run in turn, and the second is matched against the result of the first.

### `edit`: applying

1. Each edit is checked by itself, in the order of the array, and is refused in these cases:

   | Refusal | Case | The result adds |
   |---|---|---|
   | `empty` | `oldText` is empty | |
   | `not found` | `oldText` is not found, or `oldTextEnd` is not found after it | When `newText` is in the file: a remark that the edit may be applied already |
   | `not unique` | `oldText` is found more than once, or `oldTextEnd` is found more than once after it | The line numbers of the occurrences |
   | `overlap` | Its range overlaps the range of an earlier edit of the call that was accepted | |
   | `no change` | Its range already equals `newText` | |
   | `inserted before` | `newText` contains `oldText`, and the file already holds `newText` at that place. This is an insertion that was applied before, and applying it again would insert twice | |

2. The accepted edits are applied together. Every range, whether found by matching or taken from the memory, is a position in the file as it is when the call starts. The ranges are replaced from the last to the first, as in the stock tool, so that no replacement moves a range that is still to be replaced.
3. The file is written once, with the line endings and the BOM restored as the stock tool does. When no edit is accepted, nothing is written.

A file that is missing or cannot be read or written fails the whole call, as in the stock tool.

### `edit`: edits sent again

After a result with refused edits, a model may send the corrected ones only, or the whole call again, with or without changes to edits that were applied. All of these must end well.

Each edit of a call, against the `Memory` of its path:

| The edit has | Outcome | Its range |
|---|---|---|
| The three arguments of a remembered edit | `skipped`: it is already applied. It is not a refusal | |
| The `oldText` and `oldTextEnd` of a remembered edit, and another `newText` | `corrected` | The remembered one |
| Anything else | As in "applying" | Found by matching |

- The memory is a statement about the file, not about the conversation. It is kept in memory, outside the session, and a call uses it only when the file still has its hash. Otherwise it is discarded.
- After a call, the memory holds the earlier edits, with their ranges shifted, and the new ones, under the new hash. An earlier edit whose range the call touched is forgotten.
- Without a memory (the file changed, Pi was restarted), the refusals `no change` and `inserted before` and the remark of `not found` are what remains.

### `edit`: the result

- A first line gives the totals and the path.
- One line per edit follows, in the order of the array, each starting with its index:

  | Outcome | The line says |
  |---|---|
  | `applied` | The number of lines its range covered, the number of lines that replace them, and where they now are. Line numbers are those of the file after the call, since that is what a later `read` with `offset` meets |
  | `corrected` | The same, and that it replaced what the earlier call put there |
  | `skipped` | That an earlier call applied it, and that it was skipped |
  | `refused` | That it was not applied, and why |

- When some edits were refused, a last line says that the others are in the file and must not be sent again.
- `isError` is true as soon as one edit was refused. Skipped edits do not count. The result is returned, not thrown, so that `details` keeps the diff of what was applied.

An example:

```
Applied 2 of 3 edits to src/store.rs.
edits[0]: applied. Replaced 56 lines with 61 lines, now lines 34-94.
edits[1]: NOT APPLIED. oldTextEnd was found 3 times after oldText, at lines 131, 148 and 162. Quote more lines so that it is found once.
edits[2]: applied. Replaced 1 line with 3 lines, now lines 210-212.
Edits 0 and 2 are in the file: do not send them again. Send a corrected edits[1] only.
```

And the result of the whole call sent again, with `edits[1]` corrected:

```
Applied 1 of 3 edits to src/store.rs. The other 2 were applied by an earlier call.
edits[0]: already applied by an earlier call. Skipped.
edits[1]: applied. Replaced 12 lines with 14 lines, now lines 120-133.
edits[2]: already applied by an earlier call. Skipped.
```

The line counts are the model's check on an elision, whose removed lines it never quoted.

### `write`

- It delegates to the stock tool.
- The result gives line counts: `Created <path> (13 lines).` or `Replaced the whole of <path> (40 lines) with 13 lines.` The old count is read before delegating.
- `promptSnippet` and `promptGuidelines` repeat the stock ones.

### Tool documentation

Drafts, to be adjusted from test runs. They are sent with every request, so they stay short.

`edit`, `description`:

> Edit a file by replacing ranges of its text. When oldTextEnd is null, an edit replaces oldText. Otherwise it replaces everything from the start of oldText to the end of oldTextEnd. Each edit is applied or refused by itself, and the result reports each one.

Parameters:

- `edits`: One or more replacements in the file. All are matched against the file as it is before the call, and they must not overlap.
- `oldText`: Exact text at the start of the range to replace, with as many lines as it takes to be found only once in the file. When oldTextEnd is null, it is the whole range.
- `oldTextEnd`: null, or the exact text at the end of the range, with as many lines as it takes to be found only once after oldText. The text between oldText and oldTextEnd is replaced without being quoted.
- `newText`: The replacement for the whole range, written in full. When oldTextEnd is given, it replaces oldText, oldTextEnd and everything between them.

`promptSnippet`: `Replace ranges of text in a file, several per call; a long range is given by its first and last lines`

`promptGuidelines`:

- Use edit for targeted changes, with all the changes to one file in one call. Make separate edits of changes that are more than 5 lines apart.
- In edit, oldText must match the file exactly and be found only once in it. Quote the lines this takes, and no more.
- In edit, to replace or delete more than about 10 lines, do not quote them all: give their first lines as oldText and their last lines as oldTextEnd, which must be found only once after oldText. Otherwise set oldTextEnd to null.
- When the result of edit reports edits that were not applied, the others are in the file. Send corrected versions of the refused ones only.

The 5 comes from dlb. Proposed, a first value: the 10.

### Pruning

One more row for the table of kinds in pi-reader.md, "Pruning":

| Kind | Source | Full or partial | Prunes the earlier instances of its path | Pruned by a later full instance | Covered by a later drop |
|---|---|---|---|---|---|
| `write` | The result of a successful `write`. The content of the call is the model's full copy of the file from then on | Full | Yes, full and partial, the messages of `/offer` and `/add` included | No, neither its call nor its result: not by a later read, and not by a later `write` | No |

A failed `write` prunes nothing. An `edit` prunes nothing (section 1, "Rejected").

Changes to pi-reader, made in this project:

- `Kind` and the scan know `write`.
- The pruning notice must be true whether a read or a `write` caused it.
- `/files` lists a path whose latest full copy is a `write`, and says so.
- `/drop` tells the user when a `write` of the path remains in the context.

Nothing is needed for the change warnings of pi-reader.md ("Changed files"): its `tool_result` handler records the state of the file after any tool named `edit` or `write`, ours included.

### Display

- `edit`: our own `renderCall`, with the path and the number of edits, and no preview. Our own `renderResult`: the diff of what was applied, through `renderDiff`, then the refused edits.
- `write`: the stock renderers.

### Limits

- The model can still change files through `bash`. Nothing here sees it.
- An elision whose `oldTextEnd` is missing where the model expects it, and present once further down, removes more than intended. The line counts are the only signal.

## 4. To verify during development

1. `oldTextEnd` as a string or `null`: accepted in strict mode and without it, by Anthropic, OpenAI and Gemini models. Without strict mode, how often a model leaves it out or sends an empty string.
2. A returned `isError: true` with `details`: the model receives an error, and the UI shows the diff.
3. After a result with refused edits, whether the model sends only those again or the whole call, and that both end with the right file and a result without error. With Haiku and with a mid-tier model of another provider.
4. The model uses `oldTextEnd` for long ranges, and not for short ones.
5. Our `details` on `write` beside the stock renderers.
6. A `write` and reads of the same path in earlier turns: the next request carries the notices.
7. Two `edit` calls on one file in one response: each reports against the file it found.

## 5. Left to write during development

- The wording of the result lines, for one edit and for several, and of each refusal.
- The final tool documentation, from the drafts above.
- The pruning notice for both causes, with pi-reader.

## 6. Later, maybe

- A second matching pass that tolerates a consistent shift of indentation, as in dlb, with a warning in the result.
- For a text not found, the nearest lines of the file as a hint, as in Aider.
- A note in the result when the normalised pass was needed.
- A preview of the diff in `renderCall`, from our own matching.
- A refusal of elisions that remove far more lines than `newText` brings, above some size.
- A syntax check after each edit.
- A "move" mode to pinpoint a block and where it should go. (Might be easier with line numbers though.)

## 7. Order of work

1. The matching and applying, as functions of the file's text, the edits and the memory, which return the outcomes, the new text, the line counts and the new memory. Tested without Pi.
2. The `edit` override: parameters, `prepareArguments`, `execute` inside the mutation queue, the result, `details`, the documentation.
3. Display of `edit`.
4. The `write` override.
5. Pruning: the changes to pi-reader.
6. Runs with models: items 3 and 4 of section 4.

## 8. Testing

- Step 1 needs no model: cases for each refusal, for elision, for overlaps, for edits sent again, for CRLF files and for the normalised pass, compared with the stock tool where the stock tool applies.
- The rest as in pi-reader.md, section 10: Pi nested in print mode with `-e`, Haiku for the mechanics.

## 9. References

- `dist/core/tools/edit.js`, `edit-diff.js`, `write.js`, `file-mutation-queue.js`: the stock tools, and the code to port.
- `dist/core/tools/renderers/edit.js`: the stock renderer and its preview.
- pi-ai, `dist/api/constrained-sampling.js` and `dist/utils/validation.js`: strict schemas and coercion.
- `docs/extensions.md`: "Custom Tools", "Overriding Built-in Tools", "Custom Rendering".
- `examples/extensions/tool-override.ts`, `built-in-tool-renderer.ts`.
- pi-reader.md: instances, the scan, `context_edit`.
- DLB_SPECIFICATION.md, section 6: dlb's edit syntax, which the elision and the feedback come from.
