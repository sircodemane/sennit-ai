# A Clone per Feature Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each feature runs in its own `git clone --local` of the person's repo instead of a worktree, and Sennit pushes approved work back into the person's checkout.

**Architecture:** `server/workflow/git.ts` swaps its worktree operations for clone, push and count operations. The pure state machine (`machine.ts`) gains a push target, a `push` effect, a `push_finished` event and a `push` action, all governed by a new `pushBack` gate. The runner carries out the effects, pushing one at a time per feature. The web UI shows push state, a push card, the gate setting, and clone wording.

**Tech Stack:** TypeScript, Node ≥ 24.15 (`node:sqlite`), git CLI via `execFile`, React + Zustand, Vitest (+ jsdom for web).

**Spec:** `docs/superpowers/specs/2026-12-08-clone-per-feature-design.md` (read it: every "my call" there is binding).

## Global Constraints

- Run vitest from `D:/projects/sennit` (upper-case `D:`); single-file runs fail from a lower-case `d:` cwd. Full check: `npm test` and `npm run typecheck`.
- Cross-platform: paths with `path` functions only; Windows, macOS and Linux equally.
- Never `--force` a push. Agents never push; only Sennit's code does.
- Clones live at `<home>/clones/<project-id>/<slug>`; the branch is `sennit/<slug>`.
- The clone's push address is the literal `sennit-blocks-pushes-from-this-clone`.
- Config keys copied from the checkout's own (`--local`) config when set: `user.name`, `user.email`, `user.signingkey`, `commit.gpgsign`, `gpg.format`, `core.autocrlf`, `core.eol`, `core.hooksPath`.
- `pushBack` gate values `auto | ask | off`, default `auto`.
- Do not touch `~/.sennit` or restart the person's running Sennit. Tests use temp dirs.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. The person has `sennit/<slug>` checked out in their project folder: the push is refused, and the feature must keep running with a push card whose text says to check out another branch. (Task 2 maps the error; Task 4 tests the run continues.)
2. A task is approved while the next implementer has already committed: the push sends the approved task's `endCommit`, not the tip. (Task 3 and Task 4.)
3. Deleting a clone that holds read-only include files and git's read-only pack files on Windows must succeed. (Task 2.)
4. The checkout's local `user.email` differs from the global one: commits made in the clone use the checkout's. (Task 2.)
5. A feature stored with an old `worktree` and no `clone`, mid-run, loads without crashing and shows a needs-you rather than starting sessions. (Task 3 and Task 4.)

---

### Task 1: Shared types and the pushBack gate

**Files:**
- Modify: `shared/workflow.ts`
- Modify: `server/store/settings.ts` (gate validation, ~lines 75-90)
- Test: `server/store/settings.test.ts`, new `shared/workflow.test.ts`

**Interfaces:**
- Produces (in `shared/workflow.ts`):
  - `export type PushBackGate = 'auto' | 'ask' | 'off'`
  - `WorkflowGates = { planReview; taskReview; pushBack: PushBackGate }`; `DEFAULT_WORKFLOW_GATES.pushBack = 'auto'`; `workflowGatesFor` resolves `pushBack` like the others.
  - `export type CloneInfo = { branch: string; path: string; sessionCwd: string; baseCommit: string }` (replaces `WorktreeInfo`, which is deleted).
  - `export type PushState = { target?: string; pushed?: string; error?: string }`. `target`: the commit that should be in the checkout. `pushed`: the last commit pushed successfully. `error`: the last push failure's plain-words text, cleared when a push succeeds or is retried.
  - `Feature` gains `clone?: CloneInfo; push?: PushState`. `worktree?: CloneInfo` stays, documented as "only on features started before clones; never written".
  - `NeedsYouReason` gains `'started_in_worktree'`.
  - `Attention.kind` gains `'push'`. `featureAttention` returns `{ kind: 'push' }` last (after task review), when `f.push?.target !== undefined && f.push.target !== f.push.pushed && (f.push.error !== undefined || f.gates.pushBack === 'ask')`. This holds in any phase, including `done`.
  - `export function pushPending(f: Feature): boolean`: `target` set and differs from `pushed`.

- [ ] **Step 1: Write failing tests.** `shared/workflow.test.ts`: `featureAttention` returns `{kind:'push'}` for a done feature with `push: {target:'b', pushed:'a', error:'x'}` under the `auto` gate; returns `{kind:'push'}` with no error under `ask`; returns `undefined` under `auto` with no error; returns `undefined` when `target === pushed`; a `your_review` task wins over a pending push. `workflowGatesFor` defaults `pushBack` to `'auto'`, and a project override wins. `settings.test.ts`: `pushBack: 'ask'` round-trips globally and per project; `pushBack: 'sometimes'` throws `…pushBack must be auto, ask or off`.
- [ ] **Step 2: Run the tests:** `npx vitest run shared/workflow.test.ts server/store/settings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the types and the validation. The settings default must fill `pushBack` for stored settings that lack it.
- [ ] **Step 4: Run the tests again.** Expected: PASS. Run `npm run typecheck`. It now reports every `WorktreeInfo` / `worktree` use outside this file. Leave those for Tasks 2–7, but make sure nothing in `shared/` itself errors.
- [ ] **Step 5: Commit** `feat(shared): clone, push state and the pushBack gate`.

---

### Task 2: Git operations for clones

**Files:**
- Modify: `server/workflow/git.ts`, `server/paths.ts`
- Test: `server/workflow/git.test.ts` (rewrite the worktree cases as clone cases; keep the includes and setup cases)

**Interfaces:**
- Consumes: `CloneInfo` (Task 1).
- Produces:
  - `paths.ts`: `cloneDir(home, projectId, slug) = path.join(home, 'clones', projectId, slug)`. `worktreeDir` is deleted.
  - `export class CloneExists extends Error {}` (replaces `WorktreeExists`).
  - `export class PushRefused extends Error {}`: its `message` is plain words for the person.
  - `GitOps` drops `createWorktree`, `removeWorktree` and `deleteBranch`, and adds:
    - `createClone(o: { projectPath: string; gitRoot: string; clonePath: string; branch: string }): Promise<CloneInfo>`
    - `removeClone(clonePath: string): Promise<void>`
    - `pushBack(o: { clonePath: string; gitRoot: string; commit: string; branch: string }): Promise<void>`
    - `countCommits(dir: string, from: string, to: string): Promise<number>`: `git rev-list --count from..to`.
  - `copyIncludes(gitRoot, cloneRoot)` keeps its signature. Each picked entry that is a single file (not ending in `/`) is made read-only after copying (`fs.chmod(dst, 0o444)`). Entries picked as whole directories are left writable.

`createClone` does these in order:
1. Find the subfolder, as today.
2. Throw `CloneExists` if `refs/heads/<branch>` exists in `gitRoot` or `clonePath` exists.
3. Take `baseCommit = head(projectPath)`.
4. Make the parent dir.
5. `git clone --local --no-checkout -- <gitRoot> <clonePath>`, with the long timeout (`WORKTREE_ADD_TIMEOUT_MS`, renamed `CLONE_TIMEOUT_MS`).
6. In the clone, run `git checkout -q -b <branch> <baseCommit>`.
7. Run `git remote set-url --push origin sennit-blocks-pushes-from-this-clone`.
8. For each key in the Global Constraints list, run `git config --local --get <key>` in `gitRoot` (exit 1 means unset, so skip it), and set any it finds with `git config --local <key> <value>` in the clone.

If anything after step 5 starts fails, `removeClone(clonePath)` runs, then the error is rethrown.

It returns `{ branch, path: clonePath, sessionCwd: path.join(clonePath, sub), baseCommit }`.

`removeClone`:
- Walk the tree and `chmod` every file to `0o666` (git's pack files and the read-only includes would otherwise make Windows refuse), then `fs.rm(..., { recursive: true, force: true })`.
- A missing folder is not an error.

`pushBack` runs in `clonePath`: `git push <gitRoot> <commit>:refs/heads/<branch>`. It maps git's stderr to `PushRefused` with these messages:
- `refusing to update checked out branch` (or `branch is currently checked out`) → `Your project folder has ${branch} checked out, so git won't update it. Check out a different branch there, then push again.`
- `non-fast-forward`, `fetch first` or `[rejected]` → `${branch} in your project folder has commits Sennit's copy doesn't. Sennit never overwrites them; merge or remove them there, then push again.`
- Any other failure rethrows the wrapped git error.

- [ ] **Step 1: Write failing tests** (real git in temp dirs, reusing the existing `beforeEach` repo; add `.worktreeinclude` content `x.env\nnode_modules/\n` where needed):
  - `createClone` from the `pkg` subfolder returns the info with `sessionCwd` = `<clone>/pkg` and `baseCommit` = repo HEAD. The repo's branch is still `main`, the clone's branch is `sennit/csv`, and `git -C <clone> config remote.origin.pushurl` prints `sennit-blocks-pushes-from-this-clone`.
  - Plain `git push` in the clone fails.
  - With `git config user.email local@example.invalid` set in the repo, a commit made in the clone has that author email.
  - `createClone` throws `CloneExists` when the branch exists in the repo, and when the folder exists. Nothing is created in either case.
  - `copyIncludes` into a clone: `x.env` is copied, and `fs.access(x.env, W_OK)` rejects. `node_modules/p/config.json` is copied and is writable.
  - `pushBack` of a commit makes `refs/heads/sennit/csv` in the repo equal that commit. A second push of a later commit fast-forwards it.
  - `pushBack` while the repo has `sennit/csv` checked out rejects with `PushRefused`, and the message contains `checked out`.
  - `pushBack` after the repo's `sennit/csv` gained a commit of its own rejects with `PushRefused`, and the message contains `never overwrites`.
  - `removeClone` deletes a clone that contains a read-only include file and has run `git gc` (pack files). Calling it on a missing path resolves.
  - `countCommits(clone, base, HEAD)` returns `2` after two commits.
- [ ] **Step 2: Run** `npx vitest run server/workflow/git.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `git.ts` and `paths.ts`.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(git): clones, read-only includes and push back to the checkout`.

---

### Task 3: The state machine

**Files:**
- Modify: `server/workflow/machine.ts`
- Test: `server/workflow/machine.test.ts` (update the `ctx()` helper's gates to include `pushBack: 'auto'`)

**Interfaces:**
- Consumes: `CloneInfo`, `PushState` and `PushBackGate` from Task 1.
- Produces:
  - Event `worktree_ready` becomes `{ type: 'clone_ready'; clone: CloneInfo; setupCommand?: string }`, which sets `feature.clone`.
  - New event `{ type: 'push_finished'; commit: string; ok: boolean; error?: string }`.
  - New effect `{ kind: 'push' }`. The runner pushes whatever `feature.push.target` is when the push runs.
  - New `FeatureAction` `{ type: 'push' }` (add it to the union in `shared/workflow.ts` too, and to `server/workflow/actions.ts` parsing if that file lists action types).
  - Exported constant `WORKTREE_DETAIL = 'This feature was started in a worktree, which Sennit no longer runs. Finish it with your own tools in that folder, or delete it.'`

Behaviour:
- `movePushTarget(st, commit)`. If `commit` is undefined, do nothing. Otherwise set `f.push = { ...f.push, target: commit }` with `error` removed. If the target is now not equal to `pushed` and `ctx.gates.pushBack === 'auto'`, add a `push` effect.
- `approveTask` calls `movePushTarget(st, t.endCommit)` **before** `next`. `next`, on reaching `done`, calls `movePushTarget(st, st.ctx.head)`.
- `push_finished`, when ok: set `pushed = commit` and delete `error`. Then, if the target still differs from `pushed` and the gate is `auto`, add another `push` effect. When failed: set `error`.
- Action `push`: refused with `'Nothing to push.'` unless `pushPending(f)`. Otherwise delete `error` and add a `push` effect. It works in any phase.
- `restarted`: if `f.worktree && !f.clone && (phase === 'preparing' || phase === 'running')`, set `f.blocked = { reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' }` and stop handling the event. `retry` has no meaning here; the UI hides Retry for this reason, and `retry()` refuses it because the phase is not `preparing`. While preparing, the existing restart text becomes `'Sennit restarted while preparing the clone.'`

- [ ] **Step 1: Write failing tests:**
  - With the `auto` gate, approving a task whose `ctx.head` is `h2` sets `push.target = 'h2'` and the effects include `{kind:'push'}`.
  - With the `ask` gate, the same sets the target and adds no push effect.
  - With the `off` gate, there is no effect.
  - A late push: the target is `h1`, then another approval moves it to `h3`, and then `push_finished {commit:'h1', ok:true}` arrives. The result is `pushed === 'h1'`, `target === 'h3'`, and the effects include `push`. The target never takes a commit that wasn't an approved task's `endCommit` (or HEAD at done).
  - Skipping the last task makes the phase `done` and the target `ctx.head`.
  - `push_finished ok` sets `pushed` and clears `error`. If the target moved since, the effects include `push`.
  - `push_finished` failure sets `error`. Then `act({type:'push'})` clears `error` and adds a `push` effect.
  - `act({type:'push'})` with nothing pending is refused with `Nothing to push.`
  - `restarted` on a running feature with `worktree` and no `clone` gets `blocked.reason === 'started_in_worktree'`.
  - `clone_ready` sets `feature.clone` and goes on as `worktree_ready` did.
- [ ] **Step 2: Run** `npx vitest run server/workflow/machine.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Rename the remaining worktree words in comments.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(workflow): a push target and the pushBack gate in the feature machine`.

---

### Task 4: The runner

**Files:**
- Modify: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts` (convert worktree cases to clone cases; the fake `GitOps` wrappers now wrap `createClone` / `removeClone` / `pushBack`)

**Interfaces:**
- Consumes: Task 2's `GitOps` and `cloneDir`; Task 3's events and effects.
- Produces:
  - `remove(featureId, o: { removeClone: boolean }): Promise<{ cloneError?: string }>`
  - `unpushed(featureId): Promise<number>`: the number of commits in the clone not yet in the checkout. That is `countCommits(clone.sessionCwd, push?.pushed ?? clone.baseCommit, 'HEAD')`, or `0` with no clone.

Behaviour:
- `prepare` uses `createClone` with `clonePath: cloneDir(home, projectId, slug)` and `branch: sennit/<slug>`. If `copyIncludes` then fails, the error is `Sennit could not copy the .worktreeinclude files: …`. The undo calls `removeClone` (there's no branch in the checkout to delete; it was never pushed), and a cleanup failure is appended as `(Sennit could not remove the new clone: …)`. It posts `clone_ready`.
- `ctx`, `diff`, `messageInput`, `startSession` and `runSetup` read `feature.clone`. Error texts say "clone" instead of "worktree" (`'The feature has no clone yet.'`).
- The `push` effect: each entry gets `pushChain: Promise<void>`. Each push effect is chained onto it, so a feature never has two pushes at once. When it runs, it reads `e.feature.push?.target` and the project's `gitRoot`. With nothing pending it does nothing. Otherwise it calls `git.pushBack` and posts `push_finished` with `ok: true`, or `ok: false, error: err.message`. A missing project gives `error: "Sennit can't find this feature's project."`.
- `remove`: wait on `pushChain` as well as the drain. Remove the clone with `removeClone(clone.path)`. The error text is `Sennit deleted the feature but couldn't remove its clone at ${path}. Delete that folder yourself; the branch ${branch} in your project folder is kept. (${detail})`. A legacy `worktree` feature removes nothing from disk.
- `uniqueSlug` checks `cloneDir` rather than `worktreeDir`.

- [ ] **Step 1: Write failing tests** (real git, as the existing runner tests do):
  - Starting a feature makes the clone at `<home>/clones/<project>/<slug>`, and the first task's session `cwd` is inside it.
  - With `taskReview: 'off'` and `pushBack: 'auto'`, a finished task ends with `sennit/<slug>` in the repo at that task's `endCommit` (`waitFor` the ref).
  - With the repo having `sennit/<slug>` checked out, approval leaves the feature `running` with the next task started, and `push.error` containing `checked out`. After checking out `main` in the repo, `act({type:'push'})` lands the ref and clears the error.
  - `unpushed` is `0` after a successful push, and `1` after one more commit in the clone.
  - `remove(..., { removeClone: true })` deletes the clone folder and keeps `sennit/<slug>` in the repo.
  - A failing `removeClone` returns `cloneError` naming the folder.
  - A stored running feature with `worktree` and no `clone` loads, and `featureAttention` gives `needs_you` with reason `started_in_worktree`.
- [ ] **Step 2: Run** `npx vitest run server/workflow/runner.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests again.** Expected: PASS. Then `npm run typecheck`: the server side should be clean apart from `routes.ts` and `projects.ts`.
- [ ] **Step 5: Commit** `feat(workflow): run features in clones and push approved work back`.

---

### Task 5: HTTP routes and the folder list

**Files:**
- Modify: `server/http/routes.ts`, `server/store/projects.ts` (rename nothing there, since the project's own git worktrees still list)
- Test: `server/http/routes.test.ts`

**Interfaces:**
- Consumes: `runner.remove(id, { removeClone })` and `runner.unpushed(id)` from Task 4.
- Produces:
  - `POST /api/features/:id/delete` with body `{ removeClone: boolean }` (error `removeClone must be true or false.`) returns `{ cloneError?: string }`.
  - `GET /api/features/:id/unpushed` returns `{ count: number }`.
  - `GET /api/projects/:id/worktrees` keeps its path and shape (`{ path; branch? }[]`), but appends each feature clone in that project (`{ path: clone.path, branch: clone.branch }`, legacy `worktree` features excluded). `POST /api/sessions` accepts those paths, and its error becomes `Pick the project folder, one of its worktrees, or a feature's clone.`

- [ ] **Step 1: Write failing route tests** for the three changes, using the existing route test harness.
- [ ] **Step 2: Run** `npx vitest run server/http/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests again.** Expected: PASS. `npm run typecheck`: the server is clean.
- [ ] **Step 5: Commit** `feat(http): delete a feature's clone, count unpushed work, list clones as folders`.

---

### Task 6: Web: gate setting, push card and push status

**Files:**
- Modify: `web/src/components/WorkflowSettings.tsx`, `web/src/featureLabels.ts`, `web/src/components/feature/FeatureCard.tsx`, `web/src/components/feature/TaskPanel.tsx`, `web/src/featureActions.ts` if actions are listed there
- Test: `web/src/components/WorkflowSettings.test.tsx`, `web/src/featureLabels.test.ts`, `web/src/components/feature/FeatureCard.test.tsx`, `web/src/components/feature/TaskPanel.test.tsx`

**Interfaces:**
- Consumes: `PushBackGate`, `PushState`, `pushPending`, `Attention` kind `'push'`, the `push` action, and `NeedsYouReason` `'started_in_worktree'`.
- Copy (exact):
  - Settings select label `Push approved work to your project folder`, with options `auto` → `Automatically`, `ask` → `Ask me first`, `off` → `Never`. It's offered globally and per project, like the other gates.
  - The setup-command hint becomes `Runs once in each new feature clone.`
  - Phase label: `preparing worktree` becomes `preparing clone`.
  - Reason label: `started_in_worktree` → `started in a worktree`. For this reason the panel shows no Retry.
  - Push card kind label: `push failed` when `push.error` is set, else `ready to push`. Its detail line is the error, or `Approved work for ${branch} is waiting to go to your project folder.` Clicking it opens the feature (live view).
  - Task panel, under the branch chip, when `feature.clone` exists:
    - nothing pending → `In your project folder` (muted);
    - pending and `auto` with no error → `Pushing to your project folder…`;
    - pending otherwise → `Not in your project folder yet`, plus the error text if any, plus a **Push to project folder** button that sends the `push` action.
  - The done message stays as now, but uses `clone.branch` and `clone.path`. If a push is pending, it adds `The latest approved work is only in Sennit's clone so far.`
  - The branch chip reads `feature.clone ?? feature.worktree`.

- [ ] **Step 1: Write failing tests:**
  - The settings select saves `pushBack: 'ask'`.
  - The card renders `push failed` along with the error text.
  - The panel shows the button when a push is pending under `ask`, and clicking it posts `{type:'push'}`.
  - The panel shows `In your project folder` when nothing is pending.
  - There's no Retry for `started_in_worktree`.
- [ ] **Step 2: Run** `npx vitest run web/src/components/WorkflowSettings.test.tsx web/src/featureLabels.test.ts web/src/components/feature/FeatureCard.test.tsx web/src/components/feature/TaskPanel.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the push-back gate, push card and push status`.

---

### Task 7: Web: delete dialog, folder picker and docs

**Files:**
- Modify: `web/src/components/feature/DeleteFeature.tsx`, `web/src/components/NewSessionForm.tsx`, `web/src/components/App.tsx` (comment only), `README.md`, `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md` (one line under "Branch and worktree": `Superseded by 2026-12-08-clone-per-feature-design.md: features now run in clones.`)
- Test: `web/src/components/feature/DeleteFeature.test.tsx`, `web/src/components/App.test.tsx`, `web/src/components/NewSessionForm.test.tsx`

**Interfaces:**
- Consumes: Task 5's routes.
- Copy (exact):
  - Checkbox: `Also delete its clone at ${displayPath(clone.path, homeDir)}`, checked by default and shown only when `feature.clone` exists.
  - Kept line: `The branch ${branch} in your project folder is kept.`
  - When the dialog opens, it fetches `GET /api/features/:id/unpushed`. If `count > 0`, it shows (as a warning) `${count} commit${count === 1 ? '' : 's'} in the clone ${count === 1 ? "isn't" : "aren't"} in your project folder. Deleting the clone loses ${count === 1 ? 'it' : 'them'}.`
  - Legacy feature (`worktree` and no `clone`): no checkbox, and the line `Its worktree at ${path} is left as it is; remove it with git worktree remove.`
  - The request body is `{ removeClone }`, and the response is `cloneError` (shown as the feature notice, as `worktreeError` was).
  - `NewSessionForm`'s error text: `Could not list folders: …`.
  - README: the git line says Sennit uses git to detect projects, show branch names, and give each feature its own clone that it pushes approved work back from.

- [ ] **Step 1: Write failing tests:**
  - The checkbox label shows, and deleting posts `{removeClone: true}`.
  - The warning shows for `count: 2`.
  - A legacy feature shows the worktree line with no checkbox.
  - App keeps `cloneError` on screen after the feature is gone.
- [ ] **Step 2: Run** those test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all pass and typecheck is clean. Then `grep -rn "worktree" server web/src shared`: the only remaining hits are the legacy field, `.worktreeinclude`, the project's own git worktree listing, and the started-in-worktree texts.
- [ ] **Step 5: Commit** `feat(web): delete a feature's clone, and clone wording throughout`.
