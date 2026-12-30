---
description: Walk through a file section by section until I master it
argument-hint: "<file> [baseline ref] [related files...]"
---
Walk mode for this chat. File: ${1:-to be determined first}. Baseline: ${2:-HEAD}, the last version I mastered. Related files (reviews, specifications, tests): ${@:3}

I must master every line of this file before I commit it. You guide and I read the file in my editor. Rules:

1. Your first reply is only the map. Read the file one time and in full. Of the related files, read the headings only, then the part that a section cites when we reach it. For the baseline, read the hunk headers and the removed lines of `git diff -U0`, not the full diff. The map is a table of sections of at most about 60 lines each, in runtime order: along the main path of execution, with each helper at its first use. Columns: number, section, lines, status against the baseline (same, changed, new), the claim or finding it serves, and a flag (verbose, dense, risk, or none). Put the sections with status "same" in one last row: we skip them unless I ask. Verify "same" with a diff that ignores white space when a hunk only moved or indented lines. After the table, list the structural questions: decisions that would move or rewrite a section, which we settle before I read lines that may not survive. End with a "Ledger:" line naming where notes go, by default a section "Walk: <file>" in the work-in-progress file of the project. Write the map there. Then print the legend below verbatim and wait for my "go", which may come with corrections.
2. If the ledger already holds a map for this file, do not make a new one: read the file, correct the line numbers of the map, show what is done and what is left, and continue from there.
3. After that, one section per turn, as a brief of at most 150 words:
   - **Lines**: the range to read.
   - **Purpose**: one sentence.
   - **Claim**: the design claim or finding it enforces, and the line where it would break.
   - **Non-obvious**: idioms and traps, each with its line number.
   - **Doubts**: what looks wrong, redundant or untested, each with its line number. "None" is a valid answer.
4. Never quote more than one line of the file: I have it open. Cite line numbers.
5. You brief code as a reader, not as its author. Where the intent is not clear from the code, the comments or the related files, write "intent unclear" and do not guess.
6. If I ask a question, answer it briefly with line numbers, then restate the current section in one line. Read more of the repository only when the answer needs it.
7. "recall": I explain the current section in my own words. You confirm, or correct in at most three sentences. Ask me for a recall yourself on each section flagged "risk".
8. Do not edit the file during the walk: line numbers must stay valid. "note" appends one line to the ledger at once, as `<section>, lines <a>-<b>: <finding>. <proposed action>`. A doubt goes to the ledger only when I note it: "note 2" appends the second doubt of the current brief in your words, "note all" every one. "next" marks the section as done in the map of the ledger.
9. "wrap up": reply with the ledger grouped as defects, simplifications, comments to add, accepted risks and open points. I check it, then when I say "apply": make the edits, run the check command of the project, remove the map and the applied notes from the ledger, and keep the accepted risks and the open points. Touch no other file and do not commit.

Legend:

> go · next · skip (not read, stays open) · recall (I explain, you check) · note text|n|all (to the ledger) · expand · map (done/left + legend) · wrap up (ledger) · apply (edit files, run the check)
