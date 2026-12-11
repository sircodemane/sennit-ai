# Connected workstreams, plan 1: cross-feature dependencies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A task can depend on a task in another feature (any project). It waits as `blocked` until that task is approved, then Sennit wires the upstream work into the clone (a snapshot for another repo, a stacked merge for the same repo) and runs it.

**Architecture:** The per-feature state machine (`server/workflow/machine.ts`) stays pure: the runner computes each external dependency's state from every feature it holds and passes it in `Ctx`. A new pure module (`server/workflow/deps.ts`) owns references, dependency states, dependents and the whole-graph deadlock check. When a feature's tasks change, the runner posts `dependencies_changed` to the features that depend on it. Linking is a new machine effect the runner carries out with new `GitOps` functions.

**Tech Stack:** TypeScript on Node 24 (`node:sqlite`), Vitest, git CLI, React (labels only in this plan).

**Spec:** `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md` (sections Cross-feature dependencies, Wiring upstream work into a clone, Landing notes, Seeing other features, Gates: `dependencyStart`).

**This is plan 1 of 3.** Plan 2: the message stream, the assessor, task requests, conflict warnings, `absorbChanges` and `taskRequests` gates. Plan 3: the UI from the mockup round (panel strip and inline waits, answer-in-card inbox cards, the sidebar's waiting dot). This plan adds only the labels and the setting the types force.

## Global Constraints

- Cross-platform: paths with `path` functions; compare paths case- and slash-insensitively on Windows.
- Existing data reads unchanged: a bare `dependsOn` id means a task in the same feature; features saved before this plan have no `taskSeq`, `links` or `ready`.
- A qualified reference is the string `<featureId>/<taskId>`. Feature ids are UUIDs and task ids are `t<n>`, so `/` only appears in qualified references.
- Only Sennit sets a task's status. No tool sets one.
- Sennit never resumes agent work on its own after a restart: a running feature comes back paused, blocked ones included.
- Agents never push; Sennit's merge for stacking is a plain merge (`--no-ff --no-edit`), never a rebase or force.
- Vitest from `D:/projects/sennit` (upper-case drive letter): `cd D:/projects/sennit && npx vitest run <file>`.
- Gate default: `dependencyStart: 'auto'`.

## Review Focus

1. **Upstream feature deleted while a dependent is blocked**: the dependent's task goes to needs you, reason `dependency_lost`, not blocked forever. Test in Task 6.
2. **Upstream approved while Sennit was down**: after restart the dependent is paused; Resume re-checks and starts it (gate auto). Test in Task 4 (machine) and Task 6 (runner).
3. **A committed local link written with the other slash style or case on Windows** (`C:/Users/x/.sennit/...` vs `c:\users\x\.sennit\...`): still caught. Test in Task 5.
4. **Re-planning or editing away a task another feature depends on without confirming**: refused with the dependents named. Tests in Tasks 4 and 6.
5. **Two projects that are separate checkouts of the same repo** (same `origin` URL, different folders): treated as the same repo, so the dependency stacks rather than snapshots. Test in Task 5 (`sameRepo`) and Task 6.

---

## File Structure

| File | Change |
|---|---|
| `shared/workflow.ts` | new statuses, reasons, gate, `TaskLink`, ref helpers, actions, attention kind, `FeatureView.landing` |
| `server/store/settings.ts` | validate `dependencyStart` |
| `web/src/featureLabels.ts`, `web/src/components/WorkflowSettings.tsx`, `web/src/components/feature/FeatureCard.tsx` | labels and the setting the new types require |
| `server/workflow/tasks.ts` | stable task ids, qualified refs pass through |
| `server/workflow/deps.ts` (new) + test | world snapshot, dependency states, dependents, deadlock check |
| `server/workflow/machine.ts` + test | blocked, ready, linking, leak check, new actions and events |
| `server/workflow/git.ts` + test | snapshot, stack merge, same-repo check, submodule lookup, path search, local excludes, changed files |
| `server/paths.ts` | `snapshotDir` |
| `server/workflow/runner.ts` + test | ctx, notifications, validation, link effect, landing notes, tools |
| `server/workflow/tools.ts` + test | `list_features`, `read_feature`, `register_link` |
| `server/workflow/messages.ts` + test | Linked work section |
| `server/workflow/prompts/{requirements,planning,implementer}.md` | brief additions |

---

### Task 1: Types, the `dependencyStart` gate and labels

**Files:**
- Modify: `shared/workflow.ts`, `server/store/settings.ts:75-95`, `web/src/featureLabels.ts:7-16`, `web/src/components/WorkflowSettings.tsx:40-70`, `web/src/components/feature/FeatureCard.tsx:8-13`
- Test: `server/store/settings.test.ts`, `web/src/featureLabels.test.ts`, a new `shared/workflow.test.ts` if none exists (else add to it)

**Interfaces:**
- Produces (in `shared/workflow.ts`):
  - `type DependencyStartGate = 'auto' | 'ask'`; `WorkflowGates.dependencyStart: DependencyStartGate`; `DEFAULT_WORKFLOW_GATES.dependencyStart = 'auto'`; `workflowGatesFor` handles it.
  - `TaskStatus` adds `'blocked'`.
  - `NeedsYouReason` adds `'dependency_lost' | 'stack_conflict' | 'link_failed' | 'local_link_committed'`.
  - `NeedsYou.retry` adds `'link'` (meaning: check dependencies and link again).
  - `type TaskLink = { ref: string; mode: 'snapshot' | 'stack'; commit: string; upstreamTitle: string; upstreamBranch: string; path?: string; submodule?: string }` (`path`: the snapshot folder; `submodule`: the submodule path in this clone, when the upstream repo is one).
  - `Task` adds `links?: TaskLink[]` and `ready?: true` (blocked, dependencies met, waiting on the `ask` gate).
  - `Feature` adds `taskSeq?: number` (the last task number used; missing = highest `t<n>` among the tasks) and `linking?: string` (the task id whose link effect is running).
  - `FeatureView` adds `landing: string[]`.
  - `FeatureAction` adds `{ type: 'start_task'; taskId: string }` and `{ type: 'remove_dependency'; taskId: string; ref: string }`; `set_tasks` gains `confirmRemove?: boolean`.
  - `Attention.kind` adds `'start_ready'`; `featureAttention` returns `{ kind: 'start_ready', taskId }` for a task with `ready`, after `task_review` and before `push`.
  - `isExternalRef(ref: string): boolean` (contains `/`); `parseRef(ref: string): { featureId: string; taskId: string } | undefined`; `formatRef(featureId: string, taskId: string): string`.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/workflow.test.ts
it('parses and formats qualified refs', () => {
  expect(formatRef('f-1', 't3')).toBe('f-1/t3')
  expect(parseRef('f-1/t3')).toEqual({ featureId: 'f-1', taskId: 't3' })
  expect(parseRef('t3')).toBeUndefined()
  expect(parseRef('a/b/c')).toBeUndefined()
  expect(isExternalRef('f-1/t3')).toBe(true)
  expect(isExternalRef('t3')).toBe(false)
})
it('gates default dependencyStart to auto and take project overrides', () => {
  expect(DEFAULT_WORKFLOW_GATES.dependencyStart).toBe('auto')
  const s = { gates: DEFAULT_WORKFLOW_GATES, projects: { p1: { gates: { dependencyStart: 'ask' as const } } } }
  expect(workflowGatesFor(s, 'p1').dependencyStart).toBe('ask')
})
it('a ready blocked task asks for a start, after reviews and before a push', () => {
  // build a FeatureView with tasks [approved, blocked+ready] and push pending under pushBack 'ask'
  expect(featureAttention(view)).toEqual({ kind: 'start_ready', taskId: 't2' })
})
// server/store/settings.test.ts
it('accepts dependencyStart auto/ask and rejects others', () => {
  // parse a settings doc with workflow.gates.dependencyStart = 'ask' → kept; = 'off' → throws '…dependencyStart must be auto or ask'
})
// web/src/featureLabels.test.ts
it('labels the blocked status and the new reasons', () => {
  expect(TASK_STATUS_LABEL.blocked).toBe('blocked')
  expect(REASON_LABEL.dependency_lost).toBe('dependency lost')
  expect(REASON_LABEL.stack_conflict).toBe('merge conflict')
  expect(REASON_LABEL.link_failed).toBe('linking failed')
  expect(REASON_LABEL.local_link_committed).toBe('local link committed')
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run shared/workflow.test.ts server/store/settings.test.ts web/src/featureLabels.test.ts`
Expected: FAIL (`formatRef` not exported, labels missing).

- [ ] **Step 3: Implement the types and helpers above; the settings check (`'${where}.dependencyStart must be auto or ask'`, following `pushBack`); the labels; a `DEPENDENCY_START_LABEL: Record<DependencyStartGate, string> = { auto: 'Start on its own', ask: 'Ask me' }` and its select in `WorkflowSettings.tsx` next to the push-back select, labelled "When another feature's work is ready"; `FeatureCard.kindLabel` returns `'Ready to start'` for `start_ready`.**

- [ ] **Step 4: Run the tests and the typecheck**

Run: `cd D:/projects/sennit && npx vitest run shared/workflow.test.ts server/store/settings.test.ts web/src/featureLabels.test.ts && npm run typecheck`
Expected: PASS, typecheck clean (fix any exhaustive `switch`/`Record` the new members break).

- [ ] **Step 5: Commit**

```bash
git add shared/ server/store/ web/src/
git commit -m "feat(shared): cross-feature dependency types and the dependencyStart gate"
```

---

### Task 2: Stable task ids and qualified references in plans and edits

**Files:**
- Modify: `server/workflow/tasks.ts`
- Test: `server/workflow/tasks.test.ts`

**Interfaces:**
- Consumes: `isExternalRef` (Task 1).
- Produces:
  - `validatePlan(input: unknown, o?: { seq?: number }): { ok: true; tasks: Task[]; seq: number } | { ok: false; errors: string[] }`. Ids are `t${seq+1}`, `t${seq+2}`, …; the returned `seq` is the last number used. Default `seq` 0.
  - `editTasks(current: Task[], edits: unknown, o?: { seq?: number }): { ok: true; tasks: Task[]; seq: number } | { ok: false; errors: string[] }`. New tasks continue from `max(o.seq, highest t<n> in current)`.
  - `seqOf(feature: { taskSeq?: number }, tasks: Task[]): number` — `taskSeq` or the highest `t<n>`.
  - In `dependsOn`, an entry for which `isExternalRef` is true is kept as given and skipped by `checkList`'s local checks (the runner checks it, Task 6). In `validatePlan`, a `dependsOn` entry that is not a key and is external passes through; one that is neither is the existing "which no task has" error.

- [ ] **Step 1: Write the failing tests**

```ts
it('numbers a re-plan after the feature’s last task number', () => {
  const r = validatePlan([{ key: 'a', title: 'A', now: 'n', want: 'w', doneWhen: 'd' }], { seq: 4 })
  expect(r).toMatchObject({ ok: true, seq: 5 })
  expect(r.ok && r.tasks[0].id).toBe('t5')
})
it('keeps qualified refs to other features as given', () => {
  const r = validatePlan([{ key: 'a', title: 'A', now: 'n', want: 'w', doneWhen: 'd', dependsOn: ['f-up/t3'] }])
  expect(r.ok && r.tasks[0].dependsOn).toEqual(['f-up/t3'])
})
it('still rejects an unknown local key', () => {
  const r = validatePlan([{ key: 'a', title: 'A', now: 'n', want: 'w', doneWhen: 'd', dependsOn: ['zz'] }])
  expect(r).toEqual({ ok: false, errors: ['Task 1 "A" depends on "zz", which no task has.'] })
})
it('edits continue numbering from seq and keep external refs', () => {
  const cur = [task({ id: 't2' })]
  const r = editTasks(cur, [{ id: 't2', title: 'T', now: 'n', want: 'w', doneWhen: 'd', dependsOn: ['f-up/t1'] }, { title: 'New', now: 'n', want: 'w', doneWhen: 'd' }], { seq: 7 })
  expect(r.ok && r.tasks.map((t) => t.id)).toEqual(['t2', 't8'])
  expect(r.ok && r.seq).toBe(8)
  expect(r.ok && r.tasks[0].dependsOn).toEqual(['f-up/t1'])
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/tasks.test.ts`
Expected: FAIL (ids start at t1, `seq` missing).

- [ ] **Step 3: Implement as in Interfaces.** Update the two callers in `runner.ts` to pass `{ seq: seqOf(e.feature, e.tasks) }` and save the returned `seq` as `feature.taskSeq` (in `toolJob`'s `save_tasks`, carry `seq` on the `tasks_saved` event: add `seq: number` to that event and have `onTasksSaved` set `f.taskSeq = seq`; in `setTasks`, set it directly).

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/tasks.test.ts server/workflow/machine.test.ts server/workflow/runner.test.ts`
Expected: PASS (update existing machine tests' `tasks_saved` events with `seq`).

- [ ] **Step 5: Commit**

```bash
git add server/workflow/
git commit -m "feat(workflow): stable task ids and qualified dependency refs"
```

---

### Task 3: The dependency graph (`deps.ts`)

**Files:**
- Create: `server/workflow/deps.ts`, `server/workflow/deps.test.ts`

**Interfaces:**
- Consumes: `parseRef`, `isExternalRef`, `Feature`, `Task` (Task 1).
- Produces:
  - `type WorldFeature = { feature: Feature; tasks: Task[]; projectTitle: string }`; `type World = Map<string, WorldFeature>` (by feature id; deleted features are absent).
  - `type DepState = { state: 'met' } | { state: 'waiting' } | { state: 'lost'; detail: string }`.
  - `depState(world: World, ref: string): DepState` — upstream task `approved` → met; feature or task missing → lost, `detail` "<feature title> was deleted" / "<feature title> no longer has that task"; task `skipped` → lost, "<feature title> · task <n> was skipped"; otherwise waiting.
  - `depStatesFor(world: World, featureId: string): Record<string, DepState>` — keyed by ref, for every external ref in that feature's tasks.
  - `dependentsOf(world: World, featureId: string, taskIds?: string[]): { featureId: string; taskId: string; line: string }[]` — tasks in other features whose `dependsOn` names `featureId` (and, when given, one of `taskIds`). `line`: `'<dependent title> · task <n> depends on "<upstream task title>"'`.
  - `checkExternal(world: World, featureId: string, tasks: Task[]): string[]` — errors for each external ref: unknown feature ("depends on a feature Sennit doesn't have"), a feature in `requirements` or `planning` ("<title> has no saved plan yet; request a task from it later, or add the dependency once it has one"), unknown task, a ref to its own feature id ("use the task's own key"); then a deadlock check over the world with `featureId`'s tasks replaced by `tasks`: "These tasks would wait on each other forever: <a> → <b> → … → <a>."
  - Deadlock check: nodes are tasks not `approved`/`skipped`. Edges: each `dependsOn` (local id or external ref) to a node, and each task to the task before it in its feature's order (run order counts while tasks run one at a time). A cycle is an error. Edges to `approved`/`skipped` tasks are dropped.

- [ ] **Step 1: Write the failing tests**

```ts
it('met, waiting and lost', () => {
  const w = world(feat('up', [task({ id: 't1', status: 'approved' }), task({ id: 't2', status: 'implementing' }), task({ id: 't3', status: 'skipped' })]))
  expect(depState(w, 'up/t1')).toEqual({ state: 'met' })
  expect(depState(w, 'up/t2')).toEqual({ state: 'waiting' })
  expect(depState(w, 'up/t3')).toEqual({ state: 'lost', detail: 'Up · task 3 was skipped' })
  expect(depState(w, 'gone/t1')).toMatchObject({ state: 'lost' })
})
it('names dependents', () => {
  const w = world(feat('up', [task({ id: 't1', title: 'Add option' })]), feat('down', [task({ id: 't1', dependsOn: ['up/t1'] })], 'Down'))
  expect(dependentsOf(w, 'up')).toEqual([{ featureId: 'down', taskId: 't1', line: 'Down · task 1 depends on "Add option"' }])
})
it('refuses a feature without a saved plan', () => {
  const w = world(feat('up', [], 'Up', { phase: 'planning' }))
  expect(checkExternal(w, 'down', [task({ dependsOn: ['up/t1'] })])[0]).toContain('has no saved plan yet')
})
it('finds a deadlock through run order (Review Focus: A.t1 needs B.t2 while B.t1 needs A.t2)', () => {
  const w = world(feat('A', [task({ id: 't1' }), task({ id: 't2', order: 2 })]), feat('B', [task({ id: 't1', dependsOn: ['A/t2'] }), task({ id: 't2', order: 2 })]))
  const errs = checkExternal(w, 'A', [task({ id: 't1', dependsOn: ['B/t2'] }), task({ id: 't2', order: 2 })])
  expect(errs.join()).toContain('would wait on each other forever')
})
it('ignores order edges to approved tasks', () => {
  // same as above but A.t1 approved → no error
})
```

(`world`, `feat`, `task` are small builders in the test file.)

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/deps.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `deps.ts` as in Interfaces.** Cycle search: depth-first over the edge list with a recursion stack, reporting the first cycle's titles as `<feature title> · task <n>`.

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/deps.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/deps.ts server/workflow/deps.test.ts
git commit -m "feat(workflow): dependency states, dependents and the deadlock check"
```

---

### Task 4: The machine: blocked, ready, linking, the leak check

**Files:**
- Modify: `server/workflow/machine.ts`
- Test: `server/workflow/machine.test.ts`

**Interfaces:**
- Consumes: `DepState` (Task 3), Task 1 types.
- Produces:
  - `Ctx` adds `deps?: Record<string, DepState>` (by ref), `dependents?: string[]` (lines from `dependentsOf` for this feature), `leak?: string` (a local path found in the live task's commits; set by the runner only for `task_finished`).
  - `MachineEvent` adds `{ type: 'dependencies_changed' }` and `{ type: 'upstream_linked'; taskId: string; ok: true; links: TaskLink[] } | { type: 'upstream_linked'; taskId: string; ok: false; reason: 'stack_conflict' | 'link_failed'; detail: string }`.
  - `Effect` adds `{ kind: 'link'; taskId: string }`.
  - `MachineAction` gains `start_task` and `remove_dependency` (from `FeatureAction`).
  - Exported texts: `LINK_LEAK(path: string): string` = `` `Your commits contain a local path into Sennit's folders (${path}). Take it out of the commits (amend or add a commit that removes it), keep the link only in files registered with mcp__sennit__register_link, then call mcp__sennit__finish_task again.` ``; `REPLAN_DEPENDENTS(lines: string[]): string` = `` `${lines.join('; ')}. Confirm to replace the tasks.` ``.

Behaviour (each with its test):

- `next(st)` takes the first task by order whose status is `waiting` or `blocked`. With external refs, it combines `ctx.deps` over them: any lost → the task goes `needs_you` with `{ reason: 'dependency_lost', detail, retry: 'link' }`; any waiting (or a ref missing from `ctx.deps`) → `blocked`, `ready` cleared, no live session; all met → if the task is `blocked` (it waited) and `gates.dependencyStart === 'ask'` → `ready = true`, still `blocked`; otherwise `feature.linking = t.id`, status `implementing`, effect `{ kind: 'link', taskId }`. No external refs → as today.
- `upstream_linked` ok: `linking` cleared; `t.links` set; `t.startCommit` set from `ctx.head` if unset (after a stacked merge, so the review diff starts there); `begin(st, 'implementer', t.id)`. Not ok: `linking` cleared; needs you with the event's reason and detail, `retry: 'link'`.
- `dependencies_changed`: when the phase is `running`, not paused, no `live`, no `linking`, and the first open task is `blocked`: run `next`. Otherwise nothing.
- `start_task`: the task must be `blocked` with `ready`; then proceed to link as for an auto start. Else refused: `'Task <id> isn't ready to start.'`.
- `remove_dependency`: the task must be `blocked` or `needs_you` with reason `dependency_lost`; the ref is removed from `dependsOn` (refused if absent); then as `dependencies_changed`, also when the task was `needs_you` (it becomes `waiting` first).
- `retry` with `needsYou.retry === 'link'`: status back to `waiting`, `needsYou` cleared, `next`.
- `task_finished`: when `ctx.leak` is set, it acts first, with the same one-follow-up pattern as `DIRTY`: the first time, reply `{ ok: false, error: LINK_LEAK(leak) }`; the second time, needs you `{ reason: 'local_link_committed', detail: leak, retry: <live kind> }`.
- `replan`: refused with `REPLAN_DEPENDENTS(ctx.dependents)` when `ctx.dependents` is non-empty and `confirmReplace` isn't set (alongside today's hand-edited check).
- `restarted`: a running feature with no live session and not paused (blocked, or with `linking` set) comes back paused with `{ resume: { kind: 'none' } }`; `linking` is cleared and that task set back to `waiting`.
- `resume` with `resume.kind === 'none'` in `running` with no live session: as `dependencies_changed` (the first open task may be `waiting` here too: run `next`).

- [ ] **Step 1: Write the failing tests** (one `it` per behaviour above; the key ones in full):

```ts
const dep = (s: DepState['state'], detail = 'x'): DepState => (s === 'lost' ? { state: 'lost', detail } : { state: s })
it('blocks the next task while an upstream task is unfinished, without starting a session', () => {
  const s = state({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', order: 2, dependsOn: ['up/t3'] })])
  const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'h1', deps: { 'up/t3': dep('waiting') } }))
  expect(r.state.tasks[1].status).toBe('blocked')
  expect(r.state.feature.live).toBeUndefined()
  expect(r.effects.filter((x) => x.kind === 'start_session')).toEqual([])
})
it('links then starts the implementer once the upstream task is approved (gate auto)', () => {
  const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })])
  const a = step(s, { type: 'dependencies_changed' }, ctx({ deps: { 'up/t3': dep('met') } }))
  expect(a.effects).toEqual([{ kind: 'link', taskId: 't1' }])
  expect(a.state.feature.linking).toBe('t1')
  const link: TaskLink = { ref: 'up/t3', mode: 'stack', commit: 'c9', upstreamTitle: 'Up', upstreamBranch: 'sennit/up' }
  const b = step(a.state, { type: 'upstream_linked', taskId: 't1', ok: true, links: [link] }, ctx({ head: 'h2' }))
  expect(b.state.tasks[0]).toMatchObject({ status: 'implementing', startCommit: 'h2', links: [link] })
  expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
})
it('with dependencyStart ask, a met dependency marks the task ready and waits for start_task', () => { /* ready: true, no effects; then start_task → link effect */ })
it('a lost dependency needs you, and Remove dependency runs the task without it', () => { /* dependency_lost, retry 'link'; remove_dependency → link-less start: start_session implementer */ })
it('a stack conflict needs you with retry link; Retry links again', () => { /* upstream_linked ok:false stack_conflict → needs_you; retry → link effect */ })
it('a commit with a local link gets one follow-up, then needs you (local_link_committed)', () => {
  const s = running('s1', { startHead: 'h0' })
  const a = step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h1', clean: true, leak: 'C:/Users/x/.sennit/snapshots/f/abc' }))
  expect(a.reply).toEqual({ ok: false, error: LINK_LEAK('C:/Users/x/.sennit/snapshots/f/abc') })
  const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h1', clean: true, leak: 'C:/Users/x/.sennit/snapshots/f/abc' }))
  expect(b.state.tasks[0].needsYou?.reason).toBe('local_link_committed')
})
it('re-plan is refused while other features depend on this plan, unless confirmed (Review Focus 4)', () => {
  const s = state({ phase: 'plan_review' }, [task()])
  const lines = ['BHCE · task 2 depends on "Add option"']
  expect(step(s, act({ type: 'replan' }), ctx({ dependents: lines })).error).toBe(REPLAN_DEPENDENTS(lines))
  expect(step(s, act({ type: 'replan', confirmReplace: true }), ctx({ dependents: lines })).error).toBeUndefined()
})
it('a blocked feature comes back paused after a restart, and Resume re-checks (Review Focus 2)', () => {
  const s = state({ phase: 'running' }, [task({ status: 'blocked', dependsOn: ['up/t3'] })])
  const a = step(s, { type: 'restarted' }, ctx())
  expect(a.state.feature.paused).toEqual({ resume: { kind: 'none' } })
  const b = step(a.state, act({ type: 'resume' }), ctx({ deps: { 'up/t3': dep('met') } }))
  expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
})
it('a link in flight at a restart goes back to waiting', () => { /* linking: 't1', status implementing → paused, linking cleared, status waiting */ })
it('dependencies_changed does nothing while paused or with a live session', () => { /* … */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/machine.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement the behaviour above in `machine.ts`.** A helper `externalState(st, t): DepState | undefined` (undefined when the task has no external refs) combines `ctx.deps` for `t.dependsOn.filter(isExternalRef)`.

- [ ] **Step 4: Run the machine tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/machine.test.ts`
Expected: PASS, including every existing case.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/machine.ts server/workflow/machine.test.ts
git commit -m "feat(workflow): blocked tasks, linking and the local-link check in the machine"
```

---

### Task 5: Git operations for linking

**Files:**
- Modify: `server/workflow/git.ts`, `server/paths.ts`
- Test: `server/workflow/git.test.ts`, `server/paths.test.ts` (if present; else in git.test.ts)

**Interfaces:**
- Produces, on `GitOps`:
  - `snapshot(o: { source: string; commit: string; dir: string }): Promise<string>` — when `dir` exists with `HEAD` at `commit`, reuse it; otherwise `git clone --no-checkout <source> <dir>`, `git checkout --detach <commit>`, then every tracked file made read-only (`chmod 0o444`, as `copyIncludes` does). Returns `dir`.
  - `removeSnapshot(dir: string): Promise<void>` — as `removeClone`.
  - `stackMerge(o: { clonePath: string; source: string; commit: string; message: string }): Promise<{ ok: true } | { ok: false; files: string[] }>` — `git fetch <source> <commit>`, then `git merge --no-ff --no-edit -m <message> <commit>` (no-op when already an ancestor). On conflict: files from `git diff --name-only --diff-filter=U`, then `git merge --abort`, then `{ ok: false, files }`. Message: `` `Merge ${upstreamBranch} (${short}) for ${taskTitle}` `` (the runner builds it).
  - `remoteUrl(gitRoot: string): Promise<string | undefined>` — `remote.origin.url`.
  - `submodulePathFor(cloneRoot: string, url: string): Promise<string | undefined>` — from `git config -f .gitmodules --get-regexp '^submodule\..*\.url$'`, the path of the entry whose URL matches `url` after normalising (strip a trailing `.git` and `/`, lower-case the host; `git@host:a/b` equals `https://host/a/b`).
  - `findPaths(dir: string, from: string, to: string, needles: string[]): Promise<string | undefined>` — the first needle found in `git log -p --no-color <from>..<to>` output, matched case-insensitively on Windows; the caller passes both slash styles.
  - `excludeLocal(clonePath: string, paths: string[]): Promise<void>` — appends each path (as `/<path>` with forward slashes) to the file `git rev-parse --git-path info/exclude` names, once each. Throws `` `${p} is tracked by git; a link must live in a file git doesn't track.` `` when `git ls-files --error-unmatch` finds it, and `` `${p} is outside the clone.` `` when it resolves outside `clonePath`.
  - `changedFiles(dir: string, from: string, to: string): Promise<string[]>` — `git diff --name-only`.
- Produces, in `server/paths.ts`: `snapshotDir(home: string, featureId: string, commit: string): string` = `path.join(home, 'snapshots', featureId, commit.slice(0, 12))`.
- Produces, in `server/workflow/deps.ts` (pure, tested here with the git tests' repos): `sameRepo(a: { gitRoot: string; url?: string }, b: { gitRoot: string; url?: string }, platform?: NodeJS.Platform): boolean` — the same git root (case- and slash-insensitive on Windows) or the same normalised `url`.

- [ ] **Step 1: Write the failing tests** (temp repos as the existing git tests make them):

```ts
it('snapshots a commit read-only, and reuses it', async () => { /* files present at that commit; fs.access W_OK fails; second call same dir, no re-clone (mtime of .git unchanged) */ })
it('stack-merges an upstream commit, and reports conflicts without leaving a merge', async () => {
  // upstream clone commits a.txt; dependent clone merges it → a.txt present, HEAD is a merge commit
  // both edit b.txt differently → { ok: false, files: ['b.txt'] }; `git status --porcelain` empty afterwards
})
it('finds a committed local path in either slash style (Review Focus 3)', async () => {
  // commit a go.work containing C:\Users\x\.sennit\snapshots\f\abc
  const hit = await git.findPaths(dir, base, 'HEAD', ['C:/Users/x/.sennit', 'C:\\Users\\x\\.sennit'])
  expect(hit).toBeDefined()
  if (process.platform === 'win32') expect(await git.findPaths(dir, base, 'HEAD', ['c:/users/x/.sennit', 'c:\\users\\x\\.sennit'])).toBeDefined()
})
it('excludes untracked link files and refuses tracked ones', async () => {
  await git.excludeLocal(dir, ['go.work'])
  await fs.writeFile(path.join(dir, 'go.work'), 'use ../x\n')
  expect(await git.isClean(dir)).toBe(true)
  await expect(git.excludeLocal(dir, ['readme.txt'])).rejects.toThrow('readme.txt is tracked by git')
})
it('finds a submodule by its URL', async () => { /* .gitmodules with url git@github.com:org/lib.git → matches https://github.com/org/lib */ })
it('treats separate checkouts with the same origin as one repo (Review Focus 5)', () => {
  expect(sameRepo({ gitRoot: 'D:/a', url: 'git@github.com:o/r.git' }, { gitRoot: 'D:/b', url: 'https://github.com/o/r' })).toBe(true)
  expect(sameRepo({ gitRoot: 'D:/A', url: undefined }, { gitRoot: 'd:\\a', url: undefined }, 'win32')).toBe(true)
  expect(sameRepo({ gitRoot: 'D:/a', url: undefined }, { gitRoot: 'D:/b', url: undefined })).toBe(false)
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/git.test.ts server/workflow/deps.test.ts`
Expected: FAIL (functions missing).

- [ ] **Step 3: Implement as in Interfaces**, reusing `runGit`, `makeDeletable` and the URL normaliser (one function, exported from `deps.ts` as `normalizeRemote`, used by `submodulePathFor` and `sameRepo`).

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/git.test.ts server/workflow/deps.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/git.ts server/workflow/git.test.ts server/workflow/deps.ts server/workflow/deps.test.ts server/paths.ts
git commit -m "feat(git): snapshots, stacked merges, local link excludes and the link search"
```

---

### Task 6: The runner: dependencies across features

**Files:**
- Modify: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces (private unless noted):
  - `world(): World` from every entry, with `projectTitle` from `deps.projects.get(...)?.name`.
  - `ctx()` adds `deps: depStatesFor(world, id)` and `dependents: dependentsOf(world, id).map((d) => d.line)`; for `task_finished`, `leak` = `git.findPaths(clone.sessionCwd, live.startHead, 'HEAD', needles)` with needles = `deps.home` and every clone and snapshot root in both slash styles (`path.resolve(home)` with `\` and `/`).
  - `notifyDependents(featureId: string): void` — after `apply` saves a change, and after `remove`, posts `{ type: 'dependencies_changed' }` to each feature that has an external ref to `featureId`.
  - `save_tasks` and `setTasks` run `checkExternal(world, id, tasks)` and refuse with its errors (save_tasks: `Sennit could not save these tasks:\n- …`, as today). `setTasks` with tasks removed that `dependentsOf(world, id, removedIds)` names, and no `confirmRemove`, throws `` `${lines.join('; ')}. Confirm to remove them.` `` (Review Focus 4).
  - The `link` effect, `link(e, taskId)`: for each external ref of the task, the upstream entry and its approved commit (`push.target`, which contains the depended-on task's `endCommit`; fall back to that `endCommit`). Same repo (`sameRepo` with each project's `gitRoot` and `remoteUrl`) → `stackMerge` into this clone from the upstream clone (`mode: 'stack'`); else `snapshot` into `snapshotDir(home, upstreamId, commit)` (`mode: 'snapshot'`), plus `submodulePathFor(this clone, upstream url)` when the upstream has a URL. Posts `upstream_linked` (conflict → `stack_conflict` with detail `` `Merging ${upstreamBranch} conflicts in: ${files.join(', ')}. Resolve it in ${clonePath} and Retry, or remove the dependency.` ``; any other error → `link_failed`). Tracked like `prepare` (`this.track`).
  - `view()` adds `landing: landingNotes(tasks)` (exported, pure, in `runner.ts` or `deps.ts`): one line per upstream branch, newest commit wins, in task order: stack → `` `Contains ${upstreamBranch}; land after it.` ``; snapshot → `` `Uses ${upstreamTitle} work on ${upstreamBranch}, not in a release yet. Land ${upstreamTitle} first.` ``; plus, with `submodule` → `` `The submodule ${submodule} may point at ${short}, which is only in Sennit's clone and your project folder's ${upstreamBranch}.` ``.
  - Snapshot clean-up: after `load` and after `remove`, delete folders under `<home>/snapshots/` that no task's `links[].path` names (`git.removeSnapshot`; errors logged, not thrown).
  - Test helpers: a second repo and project (`project2`, id `p2`), `projects.get` resolving both.

- [ ] **Step 1: Write the failing tests**

```ts
it('a feature in another project waits on an upstream task, then runs on a snapshot of it', async () => {
  // Up (p1) runs to its implementer; Down (p2) plans with dependsOn [`${up.id}/t1`] and starts
  // → Down's first task is 'blocked', no implementer session created for Down
  // Up's task 1 is approved → Down's task goes implementing; its implementer session is created;
  // view(down).tasks[0].links[0] has mode 'snapshot' and a path under <home>/snapshots/<up.id>/;
  // the snapshot folder holds Up's committed file
  // view(down).landing[0] === `Uses ${up.title} work on sennit/<up slug>, not in a release yet. Land ${up.title} first.`
})
it('a dependency in the same repo stacks the upstream work into the clone', async () => {
  // Up and Down both in p1; when Up's task is approved, Down's clone contains Up's file and a merge commit;
  // Down's task startCommit is the merge commit; landing: `Contains sennit/<up slug>; land after it.`
})
it('a merge conflict needs you with the files named', async () => { /* both commit conflicting x.txt → reason stack_conflict, detail names x.txt */ })
it('deleting the upstream feature sends a blocked dependent to needs you (Review Focus 1)', async () => {
  // Down blocked on Up; runner.remove(up.id) → Down task needsYou.reason 'dependency_lost'
})
it('after a restart a blocked dependent is paused; Resume starts it once the upstream task is approved (Review Focus 2)', async () => {
  // Down blocked on Up's t1; runner.shutdown(); mark Up's t1 approved (with endCommit = its clone's HEAD and push.target set)
  // straight in the store with FeatureStore.save; load a new runner → Down is paused, its task still blocked, no session made;
  // act(down, resume) → Down's implementer session is created with a snapshot link
})
it('refuses a plan that names a feature without a saved plan, or a deadlock', async () => { /* save_tasks error text from checkExternal */ })
it('refuses an edit that removes a task another feature depends on, unless confirmed (Review Focus 4)', async () => { /* set_tasks without confirmRemove → error naming 'Down · task 1 depends on'; with it → saved, Down → dependency_lost */ })
it('with dependencyStart ask, a met dependency waits for Start', async () => { /* attention start_ready; act start_task → implementer created */ })
it('removes snapshots no task uses any more', async () => { /* make an orphan folder under <home>/snapshots/x/y; load → gone */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/runner.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement as in Interfaces.** `notifyDependents` runs after the save in `apply` only when the feature's phase or any task's status changed, or the feature was removed. `post` is already a no-op for a stopping or removed entry.

- [ ] **Step 4: Run the runner tests and the whole suite**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/ && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/runner.ts server/workflow/runner.test.ts
git commit -m "feat(workflow): features wait on each other's tasks, with snapshots and stacked merges"
```

---

### Task 7: Tools, the Linked work section and the briefs

**Files:**
- Modify: `server/workflow/tools.ts`, `server/workflow/runner.ts` (`toolJob`), `server/workflow/messages.ts`, `server/workflow/prompts/requirements.md`, `planning.md`, `implementer.md`
- Test: `server/workflow/tools.test.ts`, `server/workflow/messages.test.ts`, `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces:
  - `ROLE_TOOLS`: requirements `['save_spec', 'list_features', 'read_feature']`; planning `['save_tasks', 'list_features', 'read_feature']`; implementer `['finish_task', 'register_link']`.
  - `ToolCall` adds `{ tool: 'list_features' }`, `{ tool: 'read_feature'; featureId: string }`, `{ tool: 'register_link'; paths: string[] }` (1–20 non-blank paths, each under 500 chars).
  - Tool descriptions:
    - `list_features`: "List the features Sennit is working on in every project, so you can spot related work and dependencies. Read-only."
    - `read_feature`: "Read one feature's spec, tasks and the files its approved work has changed. Each task shows the reference to use in dependsOn when your task needs it."
    - `register_link`: "Register files that link this clone to another feature's work for building and testing (go.work, .cargo/config.toml and the like). They must be files git doesn't track. Sennit keeps them out of git so they are never committed."
  - Handled in `toolJob` without a machine event (they change no feature state):
    - `list_features` → JSON text: `[{ id, project, projectPath, title, phase, progress }]` for every feature except the caller's, `progress` from the same words as the sidebar line (`featureLine` logic, moved to `shared/workflow.ts` as `featureProgress(f: FeatureView): string` so server and web share it).
    - `read_feature` → JSON text: `{ id, project, title, phase, spec, tasks: [{ ref, title, want, areas, status, summary }], changedFiles }` with `ref = formatRef(id, t.id)` and `changedFiles` from `git.changedFiles(clone.sessionCwd, clone.baseCommit, push.target ?? 'HEAD')` (empty with no clone). Unknown id → `{ ok: false, error: 'Sennit has no feature with that id. Call list_features.' }`.
    - `register_link` → only from the live implementer or fixer session (else `NOT_LIVE`); `git.excludeLocal(clone.path, paths)`; reply `Registered ${n} link file(s). Sennit keeps them out of git.`; an `excludeLocal` error is returned as the tool error.
  - `MessageInput` adds `links?: TaskLink[]` (every link of the feature's tasks, latest per upstream branch). `firstMessage` for `implementer` and `fixer` adds, after the task sections, a `## Linked work` section when `links` is non-empty:

```
<upstreamTitle> (branch <upstreamBranch>, commit <short>): <how>
...
Link to this work only for building and testing, through files git doesn't track (go.work, .cargo/config.toml, npm link and the like). Register those files with mcp__sennit__register_link. Never commit a path into Sennit's folders: Sennit checks your commits for one.
```

    where `<how>` is, for a snapshot: `` `a read-only copy is at ${path}.` `` plus, with a submodule: `` ` The submodule ${submodule} is this repo: check it out at ${short} (fetch it from ${path}).` ``; for a stack: `already merged into this branch.`
  - Briefs (exact additions, each a short section):
    - `requirements.md`, new section `## Related work`: before settling the spec, call `mcp__sennit__list_features` and read any feature this work may build on or touch, in this project or another (`mcp__sennit__read_feature`). Say so in the spec when it depends on another feature's work.
    - `planning.md`, new section `## Work in other features`: use `list_features` and `read_feature`; when a task truly needs another feature's task, put that task's `ref` (`<featureId>/<taskId>`) in `dependsOn`; your task will wait until that task is approved, and Sennit wires the work in. Only depend on what the task can't do without; never depend on a feature with no saved plan.
    - `implementer.md`, new section `## Linked work` restating the Linked work rule and naming `mcp__sennit__register_link`.

- [ ] **Step 1: Write the failing tests**

```ts
// tools.test.ts
it('gives planners the read tools and implementers register_link', () => {
  expect(allowedToolsFor('planning')).toEqual(['mcp__sennit__save_tasks', 'mcp__sennit__list_features', 'mcp__sennit__read_feature'])
  expect(allowedToolsFor('implementer')).toEqual(['mcp__sennit__finish_task', 'mcp__sennit__register_link'])
  expect(parseToolCall('implementer', 'register_link', { paths: [] })).toMatchObject({ ok: false })
})
// messages.test.ts
it('implementers get a Linked work section with the snapshot path and the rule', () => {
  const m = firstMessage('implementer', { feature, task, earlier: [], spec: 'S', links: [{ ref: 'u/t1', mode: 'snapshot', commit: 'abcdef1234567', upstreamTitle: 'DAWGS', upstreamBranch: 'sennit/q', path: 'C:/h/snapshots/u/abcdef123456' }] })
  expect(m).toContain('## Linked work')
  expect(m).toContain('DAWGS (branch sennit/q, commit abcdef1): a read-only copy is at C:/h/snapshots/u/abcdef123456.')
  expect(m).toContain('mcp__sennit__register_link')
})
// runner.test.ts
it('read_feature gives refs for dependsOn and changed files', async () => { /* planner of Down calls read_feature(up.id) → tasks[0].ref === `${up.id}/t1` */ })
it('register_link keeps the file out of git, and finish_task passes the clean check', async () => { /* implementer registers go.work, writes it, commits other work, finish_task → FINISHED_REPLY */ })
it('a commit with a path into Sennit’s home gets the link follow-up', async () => { /* commit a file containing home path → reply error LINK_LEAK(...) */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/tools.test.ts server/workflow/messages.test.ts server/workflow/runner.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement as in Interfaces**, then update the briefs.

- [ ] **Step 4: Run everything**

Run: `cd D:/projects/sennit && npm test && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/ shared/ web/src/
git commit -m "feat(workflow): tools to see other features and register links; Linked work in briefs"
```
