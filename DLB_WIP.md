# Plan

Checklist towards `dlb --run`, a small subset of milestone 1 in the order of `SPECIFICATION.md` (section 1, Probable Structure).  Updated before each commit.

**Status:** nothing is built.  Next: the scaffold.

## Modules

- [ ] **Scaffold.** `main.rs` only dispatches the modes.
- [ ] **`clean.rs`.** Tests first: escape sequences, `\r` progress lines, `\r\n`, invalid UTF-8, control characters, blank runs.
- [ ] **`trim.rs`.** Tests first: repeated lines, overlong lines (with a multi-byte character at a cut), output under and over each budget, the markers.
- [ ] **`run.rs`, `tests/run.rs`.** Tests: exit codes, a signal, a command not found, the order of stdout and stderr, a missing `--`.
  - Arguments are parsed by hand.
  - The parent must hold no write end of the pipe once the child is spawned, or the read never ends.  (Probably `std::io::pipe`.)
  - One test runs the mode in an empty directory with a broken configuration file, which must not stop it.
- [ ] **Rest of milestone 1.** Waits for the spec's "TODO before building milestone 1".

## Pi Integration Notes

We'll want to extend the bash tool in a way that covers the whole command, not just the first of a `;` chain.  Checked in Pi's code and documentation on 2026-12-15:

- Its bash tool keeps the last 2000 lines or 50 KB of the output, whichever is hit first, and has no default timeout.  Our budget is far below those limits, so they do not interfere.
- An extension can replace the bash tool and rewrite each command before it runs: `createBashTool` with a `spawnHook`, in Pi's `docs/extensions.md` and `examples/extensions/bash-spawn-hook.ts`.  The details are not looked into yet.
