# spi: findings, rejected options and checks

`spi help` and the comments in `spi` are the reference for the sandbox, the clones and their commands. This file has the findings behind them, the options that were ruled out, and the checks that are not yet done.

A finding is **Tested**, **Read** or **Assumed**. Pi is 1.12.0, and paths are relative to its install directory.

## Git inside `spi`

- Tested: `.git` is read-only, so nothing can be committed from inside.
- Tested (git 2.39.5): the sandbox writes a repository whose `config` names a command as `core.fsmonitor`. "Runs" tells whether the host's git runs that command.

  | The sandbox writes | Command on the host | Runs |
  |---|---|---|
  | A repository in an untracked subdirectory | `git status` at the top | No |
  | | `git status` inside the subdirectory. A shell prompt that shows the Git status is enough | Yes |
  | | `git status` or `git diff` at the top, after `git add -A` there added the subdirectory as a submodule entry, with a warning. A user who stages what a session left does this | Yes |
  | A bare repository (`HEAD`, `objects/`, `refs/`, `config`) in any directory without a valid `.git` | `git status` there | Yes. With `safe.bareRepository = explicit` on the host, git refuses and runs nothing |
  | A Git directory with a hook, whose `config` also sets `core.pager` and `uploadpack.packObjectsHook` | `git fetch`, `git ls-remote` | No, and neither the hook nor the other two commands. `safe.bareRepository = explicit` does not prevent either command |
  | A directory whose `.git` is an empty directory | Any | Nothing: it is not a repository |

- Read (`git-upload-pack(1)`, "SECURITY"): fetching from an untrusted repository is the one operation that Git means to be safe.
- Assumed: inside the sandbox, a tracked file that `.aiignore` masks looks emptied or deleted to git, which `git add -A` would stage. Tested, with files emptied and deleted by hand: after `git update-index --skip-worktree` on them, `git status` stays clean and `git add -A` leaves them alone.

## Clones

Settled and written: a session that must commit runs in a *clone*, a copy of the project made by `spi new`, with a repository of its own that the host's git does not see.

- In a clone, the sandbox writes freely to its repository, on the branch `spi/<name>`: commits, branches, stashes, rebases. The project gets nothing but what the user fetches into that branch.
- `spi new` sets `skip-worktree` on the tracked files that `.aiignore` masks ("Git inside `spi`").
- `spi rm` moves the clone's Pi sessions to the project's directory, subdirectories included ("Sessions of a directory that is gone").
- `git push` into a clone would run its hooks on the host, unlike `git fetch` ("Git inside `spi`"): nothing in `spi` does it, and the user must not.
- The "Yes" rows of the table in "Git inside `spi`" stay possible on the host. `spi` only warns: about nested `.git`, and when `safe.bareRepository` is not `explicit`.

Rejected:

| Option | Why not |
|---|---|
| `git worktree` | Read: a work tree shares the `config` and the `hooks` of the main repository. A writable one is a writable `.git` |
| A helper outside the sandbox that commits for it | `spi` stays as the parent of `bwrap` and speaks a protocol, and the model gets no other Git write, not even to restore a file |
| A private Git directory mounted over the project's `.git` | Two Git states for one work tree |

## Sessions of a directory that is gone

- Read: Pi lists every session of a session directory when that directory is the default one of the working directory, which is how `spi` names it. The working directory recorded in a session is not compared (`dist/core/session-manager.js`, `list`).
- Read: when that recorded directory no longer exists, Pi asks whether to continue the session in the current directory or to fork it there, at startup and on `/resume` (`dist/core/session-cwd.js`). Session files moved to the directory of another project are therefore usable there, unchanged.

## Checks on the host and on Labs

Not yet done, by the maintainer.

- The allowlist of request headers, with the real OpenRouter: the tests use a stub.
  1. Run `spi`, and send "reply OK" to a Claude model, then to a model of another vendor. Both must answer.
  2. The activity report of OpenRouter must show both requests under Pi.
- Abort in the middle of a streamed response, with a real model. `tests/spi-test.sh` covers only an abort during the upload and one before the answer.
  1. Run `spi`, and send: "Write the numbers from 1 to 1000 in words, one per line, without tools."
  2. Press Esc after some lines. Pi must stop the response.
  3. Send "reply OK". Pi must get an answer.
- A clone under the real `bwrap`. So far, clones were tested with a stand-in for `bwrap`, which cannot run inside `spi`.
  1. `spi in`, then a commit and `git fetch origin` from inside.
  2. `spi fetch`, then `spi rm`, whose `git status` runs in the sandbox.
  3. A session that `spi rm` moved must be listed in the project, and Pi must ask its question when the session is opened.
- A host with a bwrap that is not setuid, a merged `/usr` and cgroup version 2: the development server "Labs" of the maintainer, after its upgrade to the versions that `spi` requires (`MIN_GIT` and those after it). Until this check passes, `spi` is verified only with a setuid bwrap: `--disable-userns`, `--size`, `--symlink` for the root, and the scope of `limit_sandbox` never ran.
  1. `make check-spi` must pass with `0 skipped`.
  2. While `spi` runs: `systemctl --user show 'spi-*.scope' -p MemoryMax -p TasksMax` must show half of the RAM and `SCOPE_TASKS`.
  3. In Pi: `!!nproc` must show 1 of the 2 processors of Labs. Then `!!timeout 20 sh -c 'for i in 1 2 3 4; do while :; do :; done & done; wait'`: the host must stay responsive, and `top` there must show the loops on one processor only (key `1`). End them with `pkill` if they continue.
  4. `cat /proc/sys/kernel/sched_autogroup_enabled`. It is 0 on this host, so the effect of the write to `/proc/self/autogroup` in `emit_init_sh` was never seen. It matters only when the value is 1.
