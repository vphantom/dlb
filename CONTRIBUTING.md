# CONTRIBUTING

This is a source-available project, so consider discussing proposed contributions with the authors in an issue before creating a pull request.

## Communication

Symbol names are in English, documentation and code comments are in ASD-STE100 English.

### Tracking Documents

- Plan non-trivial changes and ongoing progress in a `/WIP.md` in temporary Git branches.
- The readers are the maintainer and coding assistants that start with no chat history.
- Prefer unambiguous density: use the fewest words that keep the meaning intact.  If the two conflict, exactness wins.
  - State each fact one time, in one place.
  - Remove done tasks and rejected options. Keep the reason for rejected options in settled decisions to avoid them being proposed again.
  - Keep modal words ("must", "may") and reasons ("because").
  - Do not abbreviate words.
  - Write schemas as TypeScript/Rust declarations, state machines and comparisons as tables, sequences as numbered lists. Use ASD-STE100 sentences only for rationale and open questions.
  - Mark each decision as settled, proposed or open.

## Environment

- TypeScript 7.0 in NodeJS 26 with as few NPM dependencies as possible
- Rust 1.100
- CSS and JS must be compatible with "long term support" browsers as of 2025-01-01:
  - Chrome/Edge/Opera 103
  - Safari 16.4
  - Firefox 101
- Use Makefile recipes for common operations:
  - `build-dlb`
  - `check-pi`, `check-spi`, `check-dlb` are a format,build,test cycles with cleaner output, useful for coding assistants

## Coding Style

- Design principles: KISS, YAGNI, DRY, Fail Fast, Postel's law
- Synchronous code only except where the host API requires coroutines: prefer concurrency with serialization, processes and system threads.
- API documentation should include a brief summary of key design decisions to help future developers get situated quickly.
- Prefer:
  - Sticking to the Stdlib
  - Immutability where possible
  - Sort function arguments logically for the current language (i.e. most global first where currying is available, subject last when piping is available)
  - Pattern matches vs if/else chains where applicable
  - Local functions to avoid lambdas spanning multiple lines or nesting more than two matches
- Naming conventions:
  - The more local the scope, the shorter the symbols (i.e. single-letter variable names inside a 5-line function)
  - The more global the scope, the more obvious the symbols (i.e. a full verb-noun combo for a public API method, using short terms as long as clarity is preserved)

### Bash

Use `set -euo pipefail`.

### Rust

- No lifetimes in type definitions. Types own their data.
- No traits of our own. Implementing or deriving traits of stdlib and dependencies is fine.
- No hand-written macros. Using macros from stdlib and dependencies is fine.
- One error type: `anyhow::Result<T>` when the caller only reports the failure, an enum of our own as `E` when the caller matches on it.
- Development errors must use, and not handle, `assert!`, `unreachable!` or `todo!`.
- Return values: optional with `Option<T>`, with error detail with `Result<T,E>`
- Catch exceptions of library calls at the call site to convert them to return values
- No `debug_assert!` in production code.
- Strict warnings from day one. Use Clippy `clippy::unwrap_used` and `clippy::expect_used`.
- Model the domain as enums and match without wildcards, so the compiler flags every place a new variant affects.

### TypeScript

- `strict` with `noUncheckedIndexedAccess`, zero warnings.
- No escape hatches: no `any`, no `as` (except `as const`), no non-null `!`, no `@ts-ignore`.  External data enters as `unknown` and is narrowed by validation.
- Development errors must `throw new Error(...)` which is never caught.
- Return values: optional with `T | undefined`, with error detail with a shared `{ ok: true; value: T } | { ok: false; error: E }`
- Model the domain as discriminated unions and `switch` exhaustively with a `never` default. No `enum`.
- `async` only where an API (Pi, Node) imposes it; never leave a promise un-awaited.
- Plain data and functions, no classes of our own.

### Errors, Flow Control

Development Errors: a state that only a bug in our own code can cause must stop the program with a stack trace, never be handled to carry on.

Return Values: a failure expected in production (bad input, missing file, network) is a return value, never a panic or an exception of our own unless the host API requires it.

## Priorities

From most to least important:

1. Correctness
2. Readability
3. Performance
4. Feature completeness

## Workflow

1. Create/edit API documentation (`.h`, `.mli`, `.md`, etc.)
2. Create/edit implementation file skeleton with failing stubs which compile
3. Create failing tests for new behavior, property tests where necessary
4. Implement to pass all tests
5. Refactor for DRY, readability, performance
6. Add tests to reach 90% code coverage

## Security

- Follow OWASP guidelines; validate and sanitize all external input; use parametrized SQL.
- Never commit secrets (passwords, API keys, tokens).
- Never paste secrets or non-sanitized production data into LLM tools or external services.
- Development and tests use a sanitized, partial copy of production data; never full production data.
- Dependencies are pinned; upgrades follow a vulnerability management procedure, with documented exceptions.

## Automated Assistance

Coding assistant use must be tightly supervised:

1. Clarify requirements: start with a Q&A to avoid assumptions
2. Select the best solution and justify the choice in a `WIP.md`
3. Master every single line you commit!  Assistant commits are drafts, to be owned by whoever merges them.
4. Deferred review: a file with generated content not thoroughly reviewed must be listed in `TO_REVIEW.txt` as temporary technical debt.
5. Review assistant output before running it outside a sandbox.
6. Coding assistant must never create or switch Git branches, push, merge into `main` or create repositories.
7. Coding assistants should create/modify files with their harness' edit tools, because these stop on mis-matches and show changes for review. Scripts are for bulk mechanical changes or when no edit tool is available.

Some tools honor `.aiignore`: these paths are off-limits to assistants and may appear empty to them.

Coding assistants must stop and ask for clarifications or confirmation when:

- Docs, specs or plans are ambiguous or incorrect for the immediate goal;
- New dependencies are required;
- A `make check` or similar feedback failed 3 consecutive times.

## Git

### Branches

* **main** — Latest fully-usable version.
* **stable** — Latest production-ready version.

Any work spanning more than a single day or not ready for `main` needs a private branch (`git checkout -b 12345-uuuuu-keywords`) with an issue number, optional username, plus 1-3 descriptive keywords, so that commits can be pushed at least once per day as a precaution against data loss and to facilitate rollbacks during development.  Track your `WIP.md` files in those branches.

After a final peer review, update with `git merge main`, switch to `main` to `git merge --no-commit --squash ...`, discard the `WIP.md` and create one or a handful of official commits.

Coding assistants may commit only to the branch they were started on, and only when the repository is writable, otherwise they leave changes in the work tree.

### Commit Messages

Summarize the work done and always refer to GitHub issues involved, if any, in 50 to 72 characters, like "EDI: VAT support, fix GST support (#1234 #2345)"  Exceptionally, a blank line and further details in Markdown may follow, wrapped to 72 characters.
