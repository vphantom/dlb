# Pi extensions

Making the most out of Pi in line with dlb's ambitions as a medium term stop-gap.  Relevant files and locations:

- `DLB_SPECIFICATION.md`: Rust dlb, the settled design, mostly milestone 1
- `DLB_BRAINSTORM.md`: Rust dlb, all the rest
- `pi-extensions/distill/README.md`: design of pi-distill, the Pi tool and command that remove exploration from the context
- `pi-director.md`: spec for a Pi director that delegates steps and reviews to subagents
- `pi-reader.md`: spec for a Pi read tool replacement
- `pi-editor.md`: spec for Pi edit and write tool replacements
- `spi`: bwrap around Pi to try to make it safe, Git helper commands
- `/home/lis/.node_modules_global/lib/node_modules/@earendil-works/pi-coding-agent/`: where Pi is installed
  - `docs/`: Pi's documentation
  - `examples/extensions/`: Pi example extensions
  - `examples/extensions/README.md`: Index with one-liners detailing the examples

This file coordinates the creation of the four specified extensions. pi-distill is complete. The others are not implemented. The extensions must work with any model.

## Order of work

Settled.

| | Work | Why here |
|---|---|---|
| 1 | pi-distill, all of it | It depends on no other extension, and every later session gains from it, the sessions that build the others included. It builds the `context_edit` mechanism that pi-reader and pi-editor need, and verifies it on the simplest rules |
| 2 | pi-director, steps 1 to 3 of its section 8 | Delegation of the next items |
| 3 | pi-reader | Its pruning extends the scan of pi-distill |
| 4 | pi-editor | It builds on pi-reader |

Open: when steps 4 to 6 of pi-director are done.

## Next action

1. spi: the checks of "spi: checks on the host and on Labs" below.
2. Item 2 of the order of work: pi-director, steps 1 to 3 of its section 8.

Settled: TypeScript tests run with `node --test`, from `make check-pi`. A test is a `*.test.ts` file beside the file that it tests.

## What the extensions share

| Piece | First written in | Then used by |
|---|---|---|
| A scan of the branch that tells what to remove, without state | pi-distill, `scan.ts` | pi-reader (pruning, `/files`, `/drop`), pi-editor (pruning) |
| A `turn_end` handler that returns `context_edit` entries | pi-distill, `index.ts` and `deliver.ts` | The same |
| The findings on `context_edit`, on the cache after an edit, and on what the providers accept | pi-distill, README.md, "What Pi allows" | pi-reader, section 6, items 3 and 6 |

Open: whether the shared code is a module that each extension imports, or whether the handlers of each extension stay separate. Pi chains the `turn_end` handlers of several extensions, so both work.

## Changes to make to the other specs

Proposed: the user has not reviewed them. Each is applied when the work on its spec starts.

| Spec | Change |
|---|---|
| pi-reader.md, section 5, "`read`", the limit on `bash` | The content that the model saw through `bash` leaves the context with a distillation |
| pi-reader.md, "Pruning", and pi-editor.md, section 1, "Rejected" | New rule, from the user: a full copy of a file prunes the earlier `edit` calls on it. The response of such a call is omitted whole when it holds nothing else, which leaves no stub: the reason given against rewriting arguments no longer holds. Open: the same for a `write` that a later full copy follows, which pi-editor.md now never prunes |
| pi-editor.md, "`edit`: the result" | A call with refused edits has `isError`, and part of it is in the file. pi-distill must then keep it: its rule for a failed `edit` reads `details.outcomes` |
| pi-director.md, section 4, the prompts | The `developer` prompt tells the subagent to distill within its loop of lint, compile and test. The director distills after each `commit` |
| pi-director.md, section 7, "Pruning what the director read" | A distillation removes what the director saw through `bash` (`git diff`). Its reads stay, for pi-reader's pruning |
| pi-director.md, section 9, the rows "Command output" and "`btw`" | pi-distill reduces command output, once a run of commands has ended. Nothing reduces it inside that run. The `bash` hook is no longer planned |

`pi-extensions/distill/README.md`, "Rejected options", has the options that were ruled out, with their reasons: among them the subagent for exploration, and the automatic distillation.

## spi: checks on the host and on Labs

Not yet done.

- The allowlist of request headers, with the real OpenRouter: the tests use a stub.
  1. Run `spi`, and send "reply OK" to a Claude model, then to a model of another vendor. Both must answer.
  2. The activity report of OpenRouter must show both requests under Pi.
- Abort in the middle of a streamed response, with a real model. `tests/spi-test.sh` covers only an abort during the upload and one before the answer.
  1. Run `spi`, and send: "Write the numbers from 1 to 1000 in words, one per line, without tools."
  2. Press Esc after some lines. Pi must stop the response.
  3. Send "reply OK". Pi must get an answer.
- A host with a bwrap that is not setuid, a merged `/usr` and cgroup version 2: the development server "Labs" of the maintainer, after its upgrade to the versions that `spi` requires (`MIN_GIT` and those after it). Until this check passes, `spi` is verified only with a setuid bwrap: `--disable-userns`, `--size`, `--symlink` for the root, and the scope of `limit_sandbox` never ran.
  1. `make check-spi` must pass with `0 skipped`.
  2. While `spi` runs: `systemctl --user show 'spi-*.scope' -p MemoryMax -p TasksMax` must show half of the RAM and `SCOPE_TASKS`.
  3. In Pi: `!!nproc` must show 1 of the 2 processors of Labs. Then `!!timeout 20 sh -c 'for i in 1 2 3 4; do while :; do :; done & done; wait'`: the host must stay responsive, and `top` there must show the loops on one processor only (key `1`). End them with `pkill` if they continue.
  4. `cat /proc/sys/kernel/sched_autogroup_enabled`. It is 0 on this host, so the effect of the write to `/proc/self/autogroup` in `emit_init_sh` was never seen. It matters only when the value is 1.
