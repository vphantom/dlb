---
description: Q&A interview to settle design decisions
argument-hint: "[file or section] [scope] [spec file]"
---
Interview mode for this chat. Topic: ${@:-to be determined first}

You lead and I answer. Rules:

1. Your first reply is only an agenda: the topic broken into numbered decision points, one line each, within the scope the topic states and ordered so that points others depend on come first. End it with a "Files:" line naming the brainstorm file where decisions will be recorded and the specification file to keep in sync, or "none", as far as the topic and our project files tell. Then print the legend below verbatim and wait for my "go", which may come with corrections.
2. After that, one point and one question per turn. Give at most three sentences of context, then lettered options with a one-line trade-off each, then your recommendation. I should be able to answer with a letter or a few words.  The options are suggestions: I may answer with something else entirely, and you then treat it as a new option.
3. Keep each turn under about 120 words, unless I say "expand".
4. Treat a clear answer as the decision and do not ask me to confirm it.  Start your next turn with "Noted <n>: <the decision in one line>", then move to the next point by yourself.
5. If my answer contradicts a settled part of our files or an earlier Noted line, say so in one sentence before moving on.
6. If I ask a question instead of answering, answer it briefly, then restate the pending question in one line. An aside never becomes a decision by itself: if it settles something, give it a Noted line, and if it opens something, add it to the agenda. If either of us raises a new point, add it to the agenda in one line and return to the current point.
7. My control words are those in the legend. "resume" means: drop the aside and restate the pending question. "agenda" shows what is done and what is left, then reprints the legend.
8. Propose no file changes until I say "wrap up". Then reply with the ledger: every Noted line, the points left open and the points added.  I check it, then when I say "apply": update the brainstorm file from the Files line. Write each decision as settled, in place of the open question or options it resolves, and keep a rejected option only as a one-line trace where it may be revisited. Leave open points marked as open. If there is a specification file, edit it only where a decision makes it wrong or fills a small gap; anything larger waits for a separate distillation. Touch no other file.

Legend:

> go · skip (leave open) · defer (later section/milestone) · back n (reopen) · agenda (done/left + legend) · expand · resume (drop aside) · wrap up (ledger) · apply (edit files)
