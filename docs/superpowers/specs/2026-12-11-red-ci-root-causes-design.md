# Red CI (#22): root causes and the timing audit

Investigation and design for issue #22, 2026-12-11. Decisions marked "the user" were made in conversation; the rest are Claude's calls.

## Intent

CI has been red on `main` on all three OSes since 2026-12-10, so branch protection can't go on. The user's principle (2026-12-11): **a test that depends on timing is flaky and most likely a design or architecture problem; fiddling with timing in the test is duct tape. Investigate the thing being tested and fix it so the tests don't need timing.** The user asked for a full timing audit, not just the current failures.

## Goals

- CI green on ubuntu, macOS and Windows, for the right reasons, then branch protection on `main` (three `test (<os>-latest, 24.x)` checks, enforced for admins).
- Every red-CI failure traced to a root cause, and the product bugs behind them fixed in the product.
- Tests that wait on events Sennit signals, not on clocks: no elapsed-time assertions, no fixed sleeps standing in for "it's done by now", no inner deadline that can't fire.
- Tests behave the same on the user's machine as on CI (no dependence on the user's global git config).

## Non-goals and anti-goals

- Longer timeouts, retries, or `skip` on CI as a fix. Anti-goal.
- Rewriting fake-timer tests and testing-library `waitFor`/`findBy` on mocked promises: they are deterministic already.
- Polling the OS where the process tree itself is the thing under test (`kill-tree`, `job-object`).

## What failed (12 red runs)

| Failure | OSes | Kind | Root cause |
|---|---|---|---|
| e2e "two features": `timed out waiting for Add b done` | ubuntu, windows every run; macOS sometimes | deterministic | **Git identity.** Sennit's stack merge (`server/workflow/git.ts:378`, `git merge --no-ff`) is a commit Sennit makes; CI has no global `user.name`/`user.email`, the clone copies identity only when the checkout has one (`git.ts:34`), so the merge fails, the task goes `needs_you`/`link_failed` (`runner.ts:1083,1109`), and "done" never comes. Passes locally only because the user has a global identity. Reproduced in WSL; passes with `GIT_AUTHOR_*`/`GIT_COMMITTER_*` set. |
| e2e: `timed out waiting for the card on Add a` (once) | windows | race in the harness | `SseReader.next` scans from one shared cursor (`test/http-harness.ts:66-80`); Add a's card event can arrive before Add b's `blocked` event and is skipped. Also a circular wait: the fake-Claude launcher waits (15 s) for `FAKE_REQUEST_MESSAGE` (`test/e2e-workflow.test.ts:70`), which the test sets only after seeing the card. |
| routes worktrees test (`routes.test.ts:259`) | macOS, windows every run | deterministic | **Paths not canonical.** `samePath` (`server/paths.ts:16-30`) is lexical; git and the OS report real paths (macOS `/var` → `/private/var`; Windows runner 8.3 `RUNNER~1` → `runneradmin`). |
| `claude-info.test.ts:51`, `app.test.ts:350` | macOS | deterministic | Same mechanism; test-only (the fake records `process.cwd()`, the real path). |
| git.test removeClone: `ENOENT …/objects/maintenance.lock` | macOS | flaky | Git ≥ 2.47 runs auto-maintenance detached after commits; it creates and removes `maintenance.lock` while the test lists and stats files. `maintenance.auto=false` stops it deterministically (`gc.auto=0` does not). |
| Windows EBUSY `rmdir …clones\csv`, then `clones\other already exists`; git.test linking, runner.test include copy | windows | cascade | A test **times out first** (stack-merge test ≈ 3 s locally against the 5 s default; about 70 git spawns; `createClone` alone ≈ 21 sequential spawns, `git.ts:249-270`; Windows runs auto-maintenance in the foreground on every commit). Vitest abandons the body, which keeps running git through module-level `repo`/`clone`/`clone2` (`git.test.ts:26-49`) that `beforeEach` has reassigned to the next test's folders. |
| `database is not open` / `ERR_INVALID_STATE`, `HookTimeoutError` | windows | cascade | `runner.test.ts:117` `beforeEach` times out before opening the db; `afterEach` (`:134`) closes the previous test's db a second time (`node:sqlite` double close). |
| runner.test "a fixer that requests a task parks…": `index.lock: File exists` | macOS (once) | product race | Sennit runs `git status --porcelain` in the clone on every event (`runner.ts:505`, `isClean`); `git status` takes `index.lock` opportunistically and races Claude's own `git commit`. |
| `session-log.test.ts:226-233` "append keeps up with streaming": 2349 ms > 2000 | windows | timing assertion | Each `append` is its own SQLite commit (`session-log.ts:127`); the test measures the runner's disk. |
| "Test timed out in 5000ms" (cli.test import-check, others) | windows | timing | Inner deadlines at or above the test timeout (`fake-claude.test.ts:33,193` 10 s in a 5 s test; `app.test.ts:73` 5 s in 5 s), process-spawning files on the default timeout. For `cli.test` import-check (no spawns): unconfirmed hypothesis, `PRAGMA busy_timeout = 5000` (`server/db/db.ts:15`) on the synchronous driver busy-waits the event loop while something (Defender) holds the new db files. |
| `spawn fake-claude ENOENT` in logs | macOS | not a failure | stderr from passing app tests. |

## Product bugs found (fix in the product)

1. **Missing git identity fails late** with a raw git error mid-feature. Claude's commits in the clone would fail the same way. **Decision (the user):** check when the clone is created; if `user.name` or `user.email` is missing, the feature stops at the start with a clear Needs-you ("Git doesn't know who you are in this project…"), not a stand-in identity.
2. **Paths compared as typed, while git, Claude and the OS report real paths.** Worst effect: the leak check (`homeNeedles`, `runner.ts:130,520`) looks for the home folder only as typed, so with `~/.sennit` behind a symlink, junction, `subst` drive or 8.3 name, a committed real path slips through and can be pushed. Also: one folder added under two spellings becomes two projects (`projects.ts:66-71`); the folder picker shows a different path than the project's (`projects.ts:103`, `NewSessionForm.tsx:24-25,72`); a `cwd` given through a symlink gets 400 (`routes.ts:405-406`); linked snapshots look unused and are deleted if the home's spelling changes across a restart (`runner.ts:752`). **Decision (the user):** projects store and show their real path, resolved when added; existing projects resolved once on load.
3. **Sennit's read-only git calls take `index.lock`** and can make Claude's commit fail.
4. **Git auto-maintenance runs inside clones** and can race clone removal.
5. **`WorkflowRunner.shutdown()` doesn't await the setup command's kill** (`runner.ts:365-366`), unlike `remove()` (`:316-317`).
6. **Background work has no "settled" signal.** The runner finishes work in queued effects with no public way to know it's done; that is why ~17 fixed sleeps and ~146 polls exist in `runner.test.ts`. A private `drain(e)` exists (`runner.ts:442`).
7. **Some operations return before their process is gone**: `fetchClaudeInfo` closes the job without awaiting `ended` (`claude-info.ts:108-113`).

## Timing audit (summary; full lists in the plan)

- **A. Elapsed-time assertions (6):** `session-log.test.ts:226-233`; `connection.test.ts:593, 706-707, 726, 743, 778` (real 2-3 s graces, `connection.ts:288,427`, `kill-tree.ts:3`).
- **B. Fixed sleeps (~35):** `runner.test.ts` 50 ms sleeps (`:773,959,979,982,998,1018`), `settle()` 100 ms (`:1770,2009`, used 10×), a 200 ms delay injected into `isClean` (`:317`); `app.test.ts:389`; `session-log.test.ts:119`; `fake-claude.test.ts:134,197,202`; `git.test.ts:438`.
- **C. Polls to a deadline (~221 `waitFor` + `SseReader.next`):** six hand-rolled copies of `waitFor` (`test/http-harness.ts:21`, `runner.test.ts:151`, `app.test.ts:73`, `manager.test.ts:27`, `connection.test.ts:20`, `claude-info.test.ts:15`, `job-object.test.ts:10`). Grouped by what they wait for: runner state; SSE feature state; a frame reaching the fake's transcript; session state; a process being gone; the settings cache saved.
- **D. Fake timers:** fine, except `DecisionCard.test.tsx:217` mixes real and fake time (`shouldAdvanceTime`).
- **E. Raised timeouts (29):** real git, real processes, real graces.
- **F. Non-injectable product timers tests wait out:** `killTree` 2 s grace polling at 50 ms (`kill-tree.ts:3,35`), setup kill grace 5 s (`git.ts:19`).

## Design

**Hermetic git in tests.** A vitest setup file points `GIT_CONFIG_GLOBAL` at an empty file and sets `GIT_CONFIG_NOSYSTEM=1`, so the user's machine behaves like CI. Tests that commit set their own identity per repo. This lands first: it makes the e2e failure reproduce locally.

**Git identity check.** `GitOps.identity(dir)` reads `user.name` and `user.email` as git resolves them in the checkout (`git config --get`, includes and global applied; that is what the clone copies). `prepare` checks before `createClone`; missing → `prepare_failed` with a new Needs-you reason `git_identity_missing` (label "git name and email missing"), retry `prepare`, detail naming the two settings and the `git config` commands. No clone is created, so Retry starts clean.

**Canonical paths.** `canonicalPath(p)` in `paths.ts`: `fs.realpath(path.resolve(p))`, falling back to `path.resolve(p)` when the folder doesn't exist. Applied where paths enter Sennit: `ProjectStore.add` (store and de-duplicate), `ProjectStore.load` (one-time: resolve existing paths that exist, rewrite rows only if changed, never merge projects), the home folder at startup (so `cloneDir`, `snapshotDir`, `claudeInfoDir`, `homeNeedles` use it; `homeNeedles` also keeps the typed spelling), `removeUnusedSnapshots` (compare canonical), `routes.ts:405` (resolve the requested `cwd`), and `worktrees()` (resolve each entry). `samePath` stays lexical. Temp dirs in tests stay unresolved, so CI keeps covering macOS `/private/var` and Windows 8.3; new junction/symlink tests (`fs.symlink(target, link, 'junction')`, no admin on Windows, a dir symlink on POSIX) cover it locally on every OS.

**Clone git hygiene.** `createClone` writes `maintenance.auto false` into the clone's config. `runGit` sets `GIT_OPTIONAL_LOCKS=0`. `copyConfig` reads each side with one `git config --list -z` (and the origin-only values with one more), instead of up to two calls per key.

**Shutdown awaits setup** the way `remove()` does.

**A settled signal.** `WorkflowRunner.settled(): Promise<void>` waits until every feature's queue and in-flight effects are empty, the assess batcher has nothing pending, and no push is queued, repeating until a pass finds nothing new. Tests replace fixed sleeps and "nothing else happened" polls with `await runner.settled()`.

**Processes gone before return.** `fetchClaudeInfo` awaits the process's end after closing its job.

**Injected graces, asserted paths.** `connection.test` sets `exitGraceMs`/`graceMs`/`controlTimeoutMs` small and asserts which path ran (an exit's `via: 'close' | 'grace'`), not wall time. `killTree` and the setup kill grace become injectable.

**Session log.** The perf test leaves CI and becomes a bench script (`npm run bench:session-log`) run by hand (Claude's call). `append` is synchronous and returns its envelope, so batching per tick would change its contract; if the bench shows appends can't keep up with real streaming, that is a follow-up issue, not this branch.

**e2e harness.** One `waitFor` helper whose deadline is never at or above the test's timeout (the test timeout is the budget; the helper's message names what it waited for). The SSE reader keeps each feature's latest state (folding `feature.updated`) and resolves when a predicate on that state holds, whenever the event arrived; no shared cursor across features. `claudeCommand` receives the session's meta, so the e2e test picks scenarios by role and feature instead of launch order. The vars handshake for `FAKE_REQUEST_MESSAGE` goes: when the launcher starts the assessor (known from the meta), it reads the request's message id from the feature, which already holds it, instead of waiting on the test. A session exiting with a non-zero code fails the test at once.

**Test isolation.** `git.test.ts` captures paths in per-test locals; teardown that closes a db guards against a db the failed `beforeEach` never opened.

**CI.** `ci.yml` runs on `push` to `main` and on `pull_request`, not every push. Once `main` is green, branch protection goes on as in `2026-12-11-github-issues-and-prs-design.md`.

## Left to the builder

- Exact wording of the identity Needs-you detail and how the web shows it (follow the existing `setup_failed` card).
- Whether `settled()` needs to cover the session manager too, or only the runner (start with the runner; extend if a test still polls).
- The `busy_timeout` hypothesis is unconfirmed: the plan shortens it for `importCheck`'s throwaway db; the server-wide setting is a follow-up issue, not this branch.
