# RAW NOTES

These notes have not yet found their natural place in other files.

## TODO

- [ ] spi/OCaml.  Our static builds run in an Alpine container, which Pi cannot reach: the Docker socket would amount to root on the host.  Perhaps a native switch in `~/.opam` for checks, and Docker for releases.
- [ ] spi/Rust.  Cargo cannot download in the sandbox.  To try: `cargo --offline`, with read-only binds of the host's `~/.cargo/registry` and `~/.cargo/git`, which hold no credentials.
- [ ] Merino and its Docker setup. `spi` uses bwrap, no way around that. How could I allow it to run things like `perl -c <file>` and `make test-web` or `prove` on a specific test file inside the container?

## Caching

When I'm in a Q&A with a model, I rarely manage to answer within 5 minutes.  Does Pi have a trick to extend this to 10-15 minutes affordably?

## Model Shenanigans

### Editing with Python

Often the model will create an inline Python script in a `bash` tool call and use various techniques to edit files: `s.replace()`, `re.subn()`, or a bespoke:

```python
def sub(p, pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,s.count(a),a)
        s=s.replace(a,b)
    open(p,'w').write(s)
```

Is this in reaction to `edit` from stock Pi being too limited, or would this keep happening even if we had a more token-efficient edit tool?

It completely obfuscates edits from the history.

(That said, if we did like dlb was planning, and tracked when file checksums change, we could still know which tool call was responsible for the edit, even if it's opaque like this. What we absolutely cannot keep track of is what _reading_ was hidden by `bash` tool use, and that reading is often done this way to be even more efficient than what our 4-way verdict has planned, since it avoids sending the whole file even once.)

## Pi read-only by default?

IDEA: run Pi readonly by default and have our extension allow making the session read-write.

## Provider guardrails, fallbacks

Sometimes Fable fails with "content_filter".  We should probably downgrade to Opus and try again when that happens, because it's a terminal issue.  Currently: Anthropic uses Fable 5.2 and auto-falls back to Opus 4.8 because even 5.5 has excessive filtering.

https://old.reddit.com/r/ClaudeCode/comments/1vbmatn/tip_workaround_for_fable_5_falsepositive_filter/

Looks specific to Claude Code, but there may be a hint for us:

> Please drop brief status updates in the chat while you process the files. Keep me updated step-by-step as you read the attachments in chunks.

Bonus: if you get blocked anyway, at least now you get a trace.  These might be tool calls interspersed in the response?  Might be a Claude Code thing...

AT MINIMUM: have a model flag per model per session. Once a session is content-filtered with a model, it is unrecoverable with that model.

2026-12-21 choices:
	Claude Fable 5.2 (high): 8/40 $/M tokens
		Deep open-ended R&D, multi-day autonomous loops, difficult debugging
	Claude Opus 5.6 (high): 4/20 $/M tokens
		Main architect and implementer, strong visual front-end awareness
	Claude Sonnet 5.6 (high): 2/10 $/M tokens
		Outperforms Opus 5.5 at half the price, fast
	Google Gemini 4 Neon (xhigh) (or Carbon? either is Opus-like), output is 64K though
	OpenAI GPT-6.3 Astra (xhigh) (more correlated with Anthropic than Google, more Fable-like)

Save Fable for problems you don't even know the right questions yet.  It excels at questioning assumptions, running long hypothesis-test loops, orchestration, advising lesser models stuck.

Sonnet is enough on a well-defined task: step-by-step plan, isolated features, writing test suites, fixing linter/compiler errors.  Also: auditing large diffs.

On content filtering rejections, downgrade to Opus 4.8 or Gemini 4 Neon.

Adversarial reviews with Gemini Neon or GPT Astra.

## dlb search-replace syntax

Code fences are not just backticks, they can also be tildes and, in Aider:

```
<source>markdown
<<<<<<< SEARCH
...
=======
...
>>>>>>> REPLACE
</source>
```

The keyword can be: source, code, codeblock, sourcecode.

When the files we edit contain backticks, it switches to source, and so on.

Aider: once the fence is no longer backticks, it disables rich because it
wouldn't render code fences properly with the custom tag.  That's poor!

Work-around FOR AIDER: use ~~~ instead of ``` in Markdown files intended for editing.

## Summarizing outputs (`dlb --run`)

- When we summarize output, keep the full original in the history and offer the model a way to inspect the whole thing if the summary misses key information.  (Unlikely for us, since we summarize with the main model.)  Except in external `dlb --run` where there is no session, thus we lose the original output.

- When removing the middle between 4KB head/tail, still include lines with some keywords like "error".

## Explore verdict: ranges

For chunks-are-relevant: have the model specify selections, don't have it return sections verbatim (error prone, expensive).  Claude Code uses the equivalent of `cat -n` or `nl`.  Cat recommended: fixed-width right-aligned number, TAB.  Make the model's output self-checking by asking for an anchor alongside each range to tolerate off-by-one (well, 1..5) errors:

```
{"lines": [120, 134], "first_line": "=head2 fetch", "symbol": "fetch"}
```

Bias the prompt towards over-inclusion when in doubt.

Ask the verdict of command summary to include implications.  "Test X fails due to Y; this suggests Z; next I should check W."

## Explore: automatic file map

For a file which doesn't have .h, .mli or POD, Haiku is a good candidate (Sonnet safer though!) to produce the "docs and signatures" blurb but with one caveat: for each concept, have it return its summary and a line selection for the signature, _not_ produce a signature of its own.  Label its summaries as inferred from the code.  Prompt for observable behavior, not purpose.  Encourage use of "unclear" in doubt.

### Which models to use when

Haiku would be OK to create one-liner summaries of files in the file map and to summarize a file _without context_ as a one-off.

Haiku could even extract POD from Perl and such, but as line number ranges, not as duplication of input into its output.

### Manual?

The way we include CONRIBUTING.md might be the right place for a MAP.txt/MAP.md.

Carefully curated document with one line per file (or pair of files in some languages) intentionally omitting any non-essential file to focus on the important stuff.

I had planned a way to generate this output with a command (part of which would use Haiku to generate one-liners) but we might want to just curate this as we go along...

## Discoveries about Pi

These are my personal discoveries while getting settled in Pi until dlb becomes available.  Pi is starting to look viable, with our bwrap wrapper and some extensions.  **+++** indicates a point where Pi beats expectations and challenges the need for dlb.  **---** incidates a point where Pi could probably not catch up even with an extension.

I went through `pi-director.md` section 9 "Against dlb's milestone 2" to further these thoughts.

### Sessions

#### JSONL

**+++** While I dismissed JSONL as a viable format from the start, fact is that Pi keeps line number counts sensible by storing a distinct file per session.  My largest so far is 1.5 MB.  If the entire content of a session is to be held in RAM in a native data structure, then whether it is JSONL or SQLite on disk matters a lot less: the file merely has to allow reproducing the data structure next time.

#### Forks, Modifying the past

**+++** Pi uses an accounting approach to its JSONL records: the past is never modified, and instead past-masking events are appended as they are performed, similarly to what I intended for dlb.  This means that rolling back to past point in the event chain naturally rolls back any masking done on earlier events, which regain their initial state.

### Models

**---** AFAIK we cannot fall back to our next-best-choice model during a session following a non-recoverable provider rejection (like the Anthropic Opus/Fable 5+ content filters which are way too restrictive).

Ideally, we would have a list of models and we'd use the top one not yet blacklisted, and then we would blacklist more and more as such events are encountered.  This doesn't seem to be doable with an extension, but I haven't researched extensively yet.

### Workflow

While dlb has a state machine, `pi-director.md` relies more on the model to perform state changes.  It might be doable, but it's less deterministic.

### Sandboxing

**---** Subagents have the same filesystem access that the main session has.  We cannot enforce that a developer may not edit test files, for example.  We'd need a dlb style whitelist of tools instead of the `bash` tool and a dlb style concept of some files being read-only (which changes over time, i.e. write tests first, then make them read-only and make them pass through actual code).  I'm not sure this could be practical given Pi's unrestricted nature.

### Command output

I had initially intended to run bash output through `|dlb --run` so to speak, but asking the model itself seems much more judicious.  Our upcoming `distill` extension will hopefully perform even better.

**WARNING:** In practice, I see edit/write operations performed in bash tool calls a lot. The model will create an inline Python or sed script which edits files, or it will `cat >>` because Pi's stock edit tool cannot append efficiently (I'm guessing).  Distilling these portions of tool runs may be confusing if the model doesn't explicitly note that some of these commands have effects on files.

### Context size

Overall, with stock Pi contexts grow _quickly_ to 100-300K tokens.  Just getting ready to investigate a bug fix on our legacy Perl project takes 100-150K tokens and another 100K get added for each round of work.

I have no idea how much our director, distill, editor and reader extensions will cut out of that.
