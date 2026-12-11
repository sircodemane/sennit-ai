# Red CI Root Causes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CI green on ubuntu, macOS and Windows because the product bugs and harness flaws behind the red runs are fixed, with tests that wait on events instead of clocks; then branch protection on `main`.

**Architecture:** Fix product causes where they live (git identity check, canonical paths, clone git hygiene, shutdown, a runner `settled()` signal, processes gone before return, injectable graces), then rebuild the test waits on those signals and make the test git environment hermetic so the user's machine behaves like CI.

**Tech Stack:** TypeScript, Node 24, vitest, `node:sqlite`, git CLI, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-11-red-ci-root-causes-design.md` (read it first: it has the failure table, root causes with `file:line`, and the user's two decisions).

**Where:** worktree `D:/projects/sennit/.claude/worktrees/ci-22`, branch `fix/22-red-ci` (from `origin/main` 3d38d33). Never work in `D:/projects/sennit` itself: the user's live Sennit runs from it. Run vitest from the worktree path with an upper-case `D:`. Leave the worktree (cwd back to `D:/projects/sennit`) before removing it at the end.

## Global Constraints

- No longer timeouts, retries, or CI-only skips as a fix. No new fixed sleeps. No elapsed-time assertions.
- No helper deadline at or above its test's timeout. The test timeout is the budget.
- Missing git identity → Needs-you reason `git_identity_missing`, label `git name and email missing`, `retry: 'prepare'`, no clone created (the user's decision).
- Projects store and show their real path, resolved when added; existing projects resolved once on load; never merge two existing projects (the user's decision).
- `samePath` stays lexical. Test temp dirs stay unresolved (CI keeps covering macOS `/private/var` and Windows 8.3).
- Each task: failing test first, watched failing, then the fix; one commit per task (more is fine), message ending with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` line.
- Full `npm test` must pass locally before the PR. `npm run typecheck` clean.

## Review Focus

1. **A project path that no longer exists at load** (moved drive, deleted folder): the load migration must keep the stored path, not throw or drop the project. → Task 3, test `load keeps a missing project's path as stored`.
2. **Two existing projects that resolve to the same real path:** both stay, ids unchanged, no merge. → Task 3, test `load resolves paths but never merges two projects`.
3. **Identity set only in the project's local config (not global):** the check passes and the clone still gets it via `COPIED_CONFIG_KEYS`. → Task 2, test `identity set only in the checkout passes the check`.
4. **A leak written with the *typed* home spelling** after the home is canonicalised: still caught (needles keep both). → Task 4, test in `homeNeedles` describe.
5. **`settled()` called while a feature keeps scheduling new work** (e.g. a push queued by a just-finished effect): it must loop until a pass finds nothing new, not return after one drain. → Task 7, test `settled waits for work scheduled by work it waited on`.

---

### Task 1: Hermetic git for tests (reproduce CI locally)

**Files:**
- Create: `test/git-env.ts` (vitest setup file)
- Modify: `vitest.config.ts` (`test.setupFiles: ['test/git-env.ts']`)
- Modify: any test repo setup that relied on the user's global identity (found in step 2)

**Interfaces:**
- Produces: every test process has `GIT_CONFIG_GLOBAL` = an empty temp file, `GIT_CONFIG_NOSYSTEM=1`. Tests that commit must set a repo-local identity or pass `-c user.name=… -c user.email=…`.

- [ ] **Step 1:** Write `test/git-env.ts`: create an empty file under `os.tmpdir()` once per worker, set `process.env.GIT_CONFIG_GLOBAL` to it and `process.env.GIT_CONFIG_NOSYSTEM = '1'`. Add it to `setupFiles`.
- [ ] **Step 2: Run** `npx vitest run test/e2e-workflow.test.ts`. Expected: FAIL `timed out waiting for Add b done` (the CI failure, now local). Then run the full suite (`npm test > <log>`), list every other newly failing file.
- [ ] **Step 3:** For each newly failing test whose *test fixture* commits without identity, give the fixture repo a local identity (`git config user.name Test` / `user.email test@example.com`) — except the e2e "two features" test, which Task 2 fixes. Do not touch product code in this task.
- [ ] **Step 4: Verify:** full suite → only `test/e2e-workflow.test.ts` two-features fails.
- [ ] **Step 5: Commit** `test: run git in tests with no global or system config, as on CI`.

### Task 2: Check the git identity before creating a clone

**Files:**
- Modify: `shared/workflow.ts:43-46` (`NeedsYouReason` + `'git_identity_missing'`), `:212-218` (`REASON_LABEL.git_identity_missing = 'git name and email missing'`)
- Modify: `server/workflow/git.ts` (`GitOps.identity`), `server/workflow/runner.ts:1002-1020` (`prepare`), `server/workflow/machine.ts:34` (`prepare_failed` event gains `reason?`), `:648-652` (`onPrepareFailed`)
- Modify: `test/e2e-workflow.test.ts` (the project repo sets a local identity)
- Test: `server/workflow/git.test.ts`, `server/workflow/runner.test.ts`, `server/workflow/machine.test.ts`

**Interfaces:**
- Produces: `GitOps.identity(dir: string): Promise<{ name?: string; email?: string }>` (git's resolved `user.name`/`user.email` in `dir`; `git config --get`, missing key → undefined). Machine event `{ type: 'prepare_failed'; error: string; reason?: 'git_identity_missing' }`.

- [ ] **Step 1: Failing tests.**
  - git.test `identity reads the checkout's resolved name and email`: repo with local identity → `{ name: 'Test', email: 'test@example.com' }`; repo without (global config empty per Task 1) → `{}`.
  - runner.test `a feature in a project with no git identity stops at prepare with git_identity_missing and creates no clone`: expect `feature.blocked` toMatchObject `{ reason: 'git_identity_missing', retry: 'prepare' }`, `createClone` not called, clone dir does not exist.
  - runner.test `identity set only in the checkout passes the check` (Review Focus 3): local-only identity → reaches `clone_ready`.
  - machine.test: `prepare_failed` with `reason: 'git_identity_missing'` sets `blocked.reason` to it; without `reason` stays `setup_failed`.
  - git.test `stackMerge works in a clone of a checkout with only a local identity` (the merge Sennit makes needs no global identity).
- [ ] **Step 2: Run** those files. Expected: FAIL (`identity` not a function / reason mismatch).
- [ ] **Step 3: Implement.** `prepare` calls `git.identity(project.gitRoot)` before `createClone`; if either is missing, post `prepare_failed` with `reason: 'git_identity_missing'` and detail: `Git doesn't know who you are in this project, so Claude and Sennit can't commit. Set both, then Retry: git config --global user.name "Your Name" and git config --global user.email you@example.com (or without --global, in this project only).` `onPrepareFailed` uses `reason ?? 'setup_failed'`.
- [ ] **Step 4:** In `test/e2e-workflow.test.ts`, give the project repo a local identity next to its first commit (`:51`).
- [ ] **Step 5: Verify:** the new tests and `test/e2e-workflow.test.ts` pass; the web `TaskPanel`/`TaskRow` render the new reason through `REASON_LABEL` (run `web/src/components/feature` tests).
- [ ] **Step 6: Commit** `fix(workflow): check the git identity before cloning; a missing one is a clear Needs-you`.

### Task 3: Canonical project paths

**Files:**
- Modify: `server/paths.ts` (add `canonicalPath`), `server/store/projects.ts:54-113` (`load`, `add`, `worktrees`), `server/http/routes.ts:400-410`
- Test: `server/paths.test.ts`, `server/store/projects.test.ts`, `server/http/routes.test.ts` (`:54`, `:236-268`)

**Interfaces:**
- Produces: `canonicalPath(p: string): Promise<string>` — `fs.realpath(path.resolve(p))`, on `ENOENT` returns `path.resolve(p)`.

- [ ] **Step 1: Failing tests** (all create a junction: `await fs.symlink(target, link, 'junction')`):
  - paths.test `canonicalPath resolves a link to its target, and returns a missing path resolved`.
  - projects.test `adding a folder by a link and by its target gives one project, stored by its real path`.
  - projects.test `load keeps a missing project's path as stored` (Review Focus 1).
  - projects.test `load resolves paths but never merges two projects` (Review Focus 2): two rows whose paths resolve to the same folder → both kept, ids unchanged, both paths real.
  - routes.test worktrees: `project.path` toBe `await fs.realpath(repo)`; the main worktree entry's `path` toBe `project.path`; a session posted with `cwd` = a link to the worktree is accepted (200).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement:** `add` stores and de-duplicates on `canonicalPath(dir)`; `load` resolves each row once and rewrites only changed rows; `worktrees()` maps each entry through `canonicalPath`; `routes.ts` resolves the requested `cwd` before the folder check.
- [ ] **Step 4:** `claude-info.test.ts:51` and `app.test.ts:350`: compare `await fs.realpath(...)` of both sides (test-only; the spec says no product code compares them).
- [ ] **Step 5: Verify** the four files pass. **Commit** `fix: projects store their real path, so git's and Claude's paths match them`.

### Task 4: Canonical home; leak check and snapshots by real path

**Files:**
- Modify: `server/app.ts` (`createSennit`: after creating `home`, `home = await canonicalPath(home)` before anything derives paths from it), `server/workflow/runner.ts:130-133,519-521` (needles), `:745-760` (`removeUnusedSnapshots` / `linked`)
- Test: `server/workflow/runner.test.ts` (`homeNeedles` describe `:1471`), `server/app.test.ts`

**Interfaces:**
- Consumes: `canonicalPath` (Task 3).
- Produces: `homeNeedles(home: string, platform?, typed?: string): string[]` — needles for the real home plus the typed spelling when it differs (both slash forms on win32).

- [ ] **Step 1: Failing tests:** `homeNeedles` with a typed spelling returns both (Review Focus 4); runner.test `the leak check catches a committed real-path occurrence when the home is reached through a link`; runner.test `a linked snapshot survives a restart under another spelling of the home`; app.test `createSennit resolves a home given through a link` (`claudeInfoDir` under the real path).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** to the interfaces. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix: resolve the Sennit home, so the leak check and snapshot cleanup see real paths`.

### Task 5: Clone git hygiene, and git.test isolation

**Files:**
- Modify: `server/workflow/git.ts` (`runGit` env, `createClone`, `copyConfig`), `server/workflow/git.test.ts` (per-test locals instead of module-level `repo`/`outside`/`clone`/`clone2`, `:26-49`)

- [ ] **Step 1: Failing tests:**
  - git.test `createClone turns off git's auto maintenance in the clone`: `git config --get maintenance.auto` in the clone → `false`.
  - git.test `gitEnv turns off optional locks and keeps the caller's env`: `gitEnv({ A: '1' })` → `{ A: '1', GIT_OPTIONAL_LOCKS: '0' }`; `gitEnv()` includes `process.env` keys. (`git status` skips an optional lock silently when it can't take one, so the env is the observable contract; `runGit` must use `gitEnv`.)
  - git.test `copyConfig copies the same values with one read per side`: count spawns (inject or wrap `execFile`) ≤ 3 for 8 keys; copied values unchanged from today's tests.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement:** export `gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv` returning `{ ...base, GIT_OPTIONAL_LOCKS: '0' }`, and `runGit` passes `gitEnv(o.env)`; `createClone` sets `maintenance.auto false` in the clone; `copyConfig` reads `git config --list -z` per side and compares.
- [ ] **Step 4:** Rewrite `git.test.ts` setup so each test gets its own `{ repo, outside, clone, clone2 }` from a `setup()` returned object (no module-level `let`). Set `maintenance.auto false` in the fixture repos too (the macOS `maintenance.lock` test, `:263-282`).
- [ ] **Step 5: Verify** git.test passes; run it 5 times in a row, all pass. **Commit** `fix(git): clones skip auto maintenance and optional locks; fewer git spawns; per-test fixtures`.

### Task 6: Shutdown waits for the setup command; runner.test teardown

**Files:** Modify `server/workflow/runner.ts:360-370`, `server/workflow/runner.test.ts:117-140`

- [ ] **Step 1: Failing test** runner.test `shutdown waits for a running setup command to be killed`: setup command that would run 60 s (existing pattern), `await runner.shutdown()`, then the setup's process is gone (`pidAlive` false) immediately after — no wait.
- [ ] **Step 2: Run** → FAIL. **Step 3:** `shutdown()` keeps each `e.setup`, cancels it, and awaits `setup.done` (as `remove()` does at `:316-317`).
- [ ] **Step 4:** runner.test `afterEach` closes only a db this test opened (set `db = undefined` at the start of `beforeEach`; close if defined).
- [ ] **Step 5: Verify, commit** `fix(workflow): shutdown waits for the setup command to end`.

### Task 7: `WorkflowRunner.settled()`, and runner tests that wait on it

**Files:** Modify `server/workflow/runner.ts` (public `settled`), `server/workflow/batcher.ts` (expose `idle(): boolean` or `pending(): number`), `server/workflow/runner.test.ts`

**Interfaces:**
- Produces: `WorkflowRunner.settled(): Promise<void>` — loops: drain every feature (`drain(e)`, `runner.ts:442`), flush the batcher's pending keys (run them now, as with `assessQuietMs: 0`), await queued pushes; returns when a whole pass started and found nothing.

- [ ] **Step 1: Failing tests:** `settled resolves once every feature's queue and effects are empty`; `settled waits for work scheduled by work it waited on` (Review Focus 5: an effect that queues a push); `settled resolves at once on an idle runner`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5:** Replace in runner.test: the 50 ms sleeps (`:773,959,979,982,998,1018`), `settle()` (`:1770,2009` and its 10 uses) with `await runner.settled()`; the 200 ms `isClean` delay (`:317`) with a held promise the test releases (like `heldPush`); `waitFor` polls on runner state that follow an `act`/`tool` call with `await runner.settled()` then a plain assert. Remove `runner.test.ts`'s own `waitFor` (`:151`) if nothing still needs it; otherwise import the shared one from Task 10.
- [ ] **Step 6: Verify** runner.test passes and has no `setTimeout`-based sleep left (`git grep -n "setTimeout" server/workflow/runner.test.ts` → only fake setup commands). **Commit** `test(workflow): wait on runner.settled(), not sleeps and polls`.

### Task 8: Processes are gone when calls return

**Files:** Modify `server/claude/claude-info.ts:100-115`, `server/claude/claude-info.test.ts:54,77,85,95`

- [ ] **Step 1: Failing test:** claude-info.test `fetchClaudeInfo returns only after the process has exited`: right after the await, `pidAlive(pid)` is false (no `waitFor`).
- [ ] **Step 2: Run** → FAIL. **Step 3:** after `job.close()`, await `ended` (the job kills the tree; no grace race). **Step 4:** replace the four "Claude to exit" polls with plain asserts. **Step 5: Verify, commit** `fix(claude): fetchClaudeInfo returns once Claude has exited`.

### Task 9: Graces injected and asserted by path, not wall time

**Files:** Modify `server/claude/connection.ts` (exit gains `via: 'close' | 'grace'`), `server/claude/kill-tree.ts:3,35` (grace and poll injectable), `server/workflow/git.ts:19` (setup kill grace injectable), tests `server/claude/connection.test.ts:593,706-707,726,743,778`, `server/claude/kill-tree.test.ts:27`

**Interfaces:**
- Produces: `exited: Promise<{ code: number | null; stderrTail: string; via: 'close' | 'grace' }>`; `killTree(pid, o?: { graceMs?: number; pollMs?: number })`.

- [ ] **Step 1: Failing tests:** each elapsed-time test rewritten to set `exitGraceMs`/`graceMs`/`controlTimeoutMs` to ≤ 50 and assert the path (`via`, `killTree` called, job closed) instead of `Date.now()` deltas; `exited` resolves with `via: 'grace'` when the grace timer ends it.
- [ ] **Step 2: Run** → FAIL (`via` undefined). **Step 3: Implement.** **Step 4:** remove the raised timeouts on those tests (`:596,715,747,782`, kill-tree `:27`). **Step 5: Verify:** `git grep -nE "Date\.now\(\)|performance\.now" server/claude/*.test.ts` shows no elapsed assertions. **Commit** `test(claude): assert which exit path ran, with small injected graces`.

### Task 10: e2e harness waits on state, not order or clocks

**Files:**
- Create: `test/wait.ts` (the one `waitFor`)
- Modify: `test/http-harness.ts` (`SseReader`), `server/sessions/manager.ts:43,504` (`claudeCommand(meta)`), `server/app.ts` (pass-through type), `test/e2e-workflow.test.ts`, `test/e2e.test.ts`, and the copies of `waitFor` in `server/app.test.ts:73`, `server/sessions/manager.test.ts:27`, `server/claude/connection.test.ts:20`, `server/claude/claude-info.test.ts:15`, `server/claude/job-object.test.ts:10`

**Interfaces:**
- Produces: `waitFor<T>(get, what: string, opts?: { signal?: AbortSignal }): Promise<T>` in `test/wait.ts` — polls with no deadline of its own (the test timeout ends it) and, on abort, rejects with `timed out waiting for ${what}`; vitest's `onTestFinished` aborts it so the message names what was awaited. `SseReader.feature(id, pred, what): Promise<FeatureView>` — resolves when the latest folded state of feature `id` satisfies `pred` (already true → resolves at once). `claudeCommand(meta: SessionMeta): Promise<ClaudeCommand>`.

- [ ] **Step 1: Failing tests:** http-harness test (new `test/http-harness.test.ts`) `feature() resolves on a state that arrived before the call`; `feature() is per feature: another feature's later events don't hide it`; `the reader rejects every pending wait when the stream ends`. manager.test `claudeCommand receives the session's meta`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `test/wait.ts`, `SseReader.feature`, `claudeCommand(meta)`.
- [ ] **Step 4:** e2e-workflow: scenarios chosen by `meta.workflow` role and feature title instead of `queue.shift()`; drop `vars`/`envNames` waiting — for the assessor, the launcher reads the `task_request` message id from the feature (`sennit.runner` view) and passes it as `FAKE_REQUEST_MESSAGE`; `FAKE_TARGET_FEATURE` is known when Down's implementer launches. Replace `reader.next(featureUpdate(...))` with `reader.feature(...)`. Any `session.exited` with a non-zero code fails the test at once (the reader rejects). Fix the comment about sessions ending.
- [ ] **Step 5:** Replace the hand-rolled `waitFor` copies with `test/wait.ts`. No inner deadline remains (`fake-claude.test.ts:33,193`, `app.test.ts:73`).
- [ ] **Step 6: Verify:** e2e files pass 5 runs in a row; `git grep -n "15_000\|10_000" test server -- '*.test.ts'` shows no helper deadlines. **Commit** `test: e2e waits on each feature's state; scenarios by role; one waitFor`.

### Task 11: The remaining fixed sleeps and timing tests

**Files:** `server/store/session-log.test.ts:119,226-233`, `scripts/bench-session-log.ts` (new), `package.json` (`bench:session-log`), `server/app.test.ts:389`, `test/fake-claude/fake-claude.test.ts:134,197,202`, `server/workflow/git.ts` (`runSetup` exposes `started: Promise<number>` pid), `server/workflow/git.test.ts:438`, `web/src/components/DecisionCard.test.tsx:217`, `server/cli-main.ts:60-84` (importCheck db)

- [ ] **Step 1:** Move the 5000-append perf test to `scripts/bench-session-log.ts` (prints appends/s; not in vitest). session-log.test `:119`: await an `onError` promise instead of 50 ms.
- [ ] **Step 2:** app.test `:389`: await the settings save handler's completion (expose its promise or wait for the settings broadcast) instead of 300 ms, then assert no fetch ran.
- [ ] **Step 3:** fake-claude.test: wait on the next frame / stdin EOF handling, not 100-200 ms.
- [ ] **Step 4:** `runSetup` returns `started`; git.test `:438` cancels after `await started`. Failing test first: `cancel after started kills the setup command` (no sleep).
- [ ] **Step 5:** DecisionCard.test `:217`: plain `vi.useFakeTimers()` with `userEvent.setup({ advanceTimers: vi.advanceTimersByTime })`.
- [ ] **Step 6:** `importCheck` opens its throwaway db with `busy_timeout = 0` and `journal_mode = DELETE` (no `-wal`/`-shm` in temp). Test: cli.test import-check leaves only `sennit.db` in the fixture.
- [ ] **Step 7: Verify:** `git grep -nE "setTimeout\(r(esolve)?, [0-9]" -- '*.test.ts' '*.test.tsx'` lists only fake processes' own scripts and `setTimeout(0)` drains; full suite passes. **Commit** `test: no fixed sleeps or elapsed-time checks left`.

### Task 12: CI trigger, land, protect `main`

**Files:** `.github/workflows/ci.yml`

- [ ] **Step 1:** `on: { push: { branches: [main] }, pull_request: {} }`.
- [ ] **Step 2:** Full local suite and typecheck pass. File a follow-up issue (Bug form shape) for the server-wide `busy_timeout = 5000` on the synchronous driver (spec, "Left to the builder"), and the deferred session-log batching question if the bench warrants it.
- [ ] **Step 3:** Push (the user's Sennit gate on `git push` asks), `gh pr create` with `Fixes #22`, watch CI. All three jobs green. If one fails, debug from root cause (no retries-until-green).
- [ ] **Step 4:** Branch protection: `gh api -X PUT repos/sircodemane/sennit-ai/branches/main/protection` with `required_status_checks.contexts` = the three exact check names from the PR, `strict: false`, `enforce_admins: true`, `required_pull_request_reviews: null`, `restrictions: null`. Verify with `gh api .../protection`.
- [ ] **Step 5:** `gh pr merge --auto --merge`. Verify merged and #22 closed. Leave the worktree, then remove it and the local branch. Update memory `project-tickets-in-docs.md`: protection is on.
