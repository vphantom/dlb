# dlb — Deliberate Code

LLM-based software development assistance with correctness and maintainability at the forefront.  Main goals:

- Optimize for correctness of LLM output by avoiding irrelevant content in contexts
- Reduce token usage without guesswork by having LLMs curate their own contexts
- Keep focus with distinct director vs developer contexts (subagents)
- Adversarial reviews: autonomous critiquing by other frontier models (i.e. Claude vs Gemini)
- Correctness-first workflow: highly-interactive planning sessions, then mostly-autonomous development and review runs
- Consider generated code as technical debt until thoroughly vetted

## [Pi](https://pi.dev/) (current tool)

- Utilities:
  - [x] `spi` — Safe Git handling and bwrap sandbox for Pi
- Extensions:
  - [x] `bash-timeout` — Default timeout for bash/powershell
  - [x] `contributing` — Add CONTRIBUTING, HACKING, DEVELOPMENT to AGENTS loading
  - [x] `distill` — Remove exploration from context once conclusions are known
  - [x] `readonly` — Toggle bash/edit/powershell/write tools off and on per session
  - [ ] `seats` — Model fallbacks, read-only mode, subagents
  - [x] `sequential` — Do not let bash/edit/write tools run in parallel
  - [x] `static-spinner` — Static `#` "Working" spinner when `$SSH_TTY` is detected
  - [x] `unknown-commands` — Add `:`/`;` aliases to `/`, don't send typos to LLMs
- Prompt templates:
  - [ ] `director` — Run a plan with developer and judge subagents
  - [x] `formalize` — Formalize from a brainstorm to a specification
  - [x] `interview` — Q&A interview to settle design decisions
  - [x] `master` — Walk through a file section by section until I master it
- Skills:

## Immediate TODO

- [ ] Merge `readonly` into `seats`
- [ ] Merge `bash-timeout` and `sequential` into a `seats`, as they will facilitate change detection.
- [ ] Merge `static-spinner` and `unknown-commands` into a `tweaks`

## dlb (future replacement)

- Written from scratch in Rust
- Attempts to be safe by design (Git control, sandboxed command runs)
- Built-in workflow with more advanced role coordination
- Interview mode
- Session runner and multi-user web UI
- Redmine integration

## ACKNOWLEDGEMENTS

Graph X Design Inc. https://www.gxd.ca/ sponsored part of this project.

## LICENSE AND COPYRIGHT

Copyright (c) 2026 Stéphane Lavergne <https://github.com/vphantom>

Distributed under the MIT (X11) License:
http://www.opensource.org/licenses/mit-license.php

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
