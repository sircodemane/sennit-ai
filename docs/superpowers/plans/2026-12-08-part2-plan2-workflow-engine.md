# Part 2 plan 2: the workflow engine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sennit's server runs one feature end to end: a requirements chat that saves a spec, a planner that saves tasks, a plan review gate, a worktree on a new branch, then each task through implementer → agent review ⇄ fixer → human review. It is driven by a pure state machine, saved after every transition, and reachable over HTTP. There is no UI in this plan.

**Architecture:** New `server/workflow/` modules: `tasks.ts` (validation and editing), `store.ts` (the feature folders), `git.ts` + `worktree-include.ts` + `diff.ts` (worktrees, setup, diffs), `machine.ts` (pure transitions: `(state, event, ctx) → state + effects + tool reply`), `tools.ts` (each role's Sennit tools), `messages.ts` + `prompts/*.md` (briefs and first messages), and `runner.ts`, which owns features, serializes events per feature, saves state, carries out effects through the `SessionManager`, and hosts the tools. The manager learns to launch workflow sessions (brief, allowed tools, tool host, role rules). The runner hears session events by tapping the manager's `broadcast` in `app.ts`. Shared types go in `shared/workflow.ts` for plan 3's UI.

**Tech Stack:** TypeScript on Node 26 (run directly, `.ts` imports), vitest, `git` through `execFile`, the scriptable fake Claude in `test/fake-claude/`. No new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`. Builds on plan 1 (`docs/superpowers/plans/2026-12-08-part2-plan1-plumbing.md`): `ToolHost`/`SennitTool`/`ToolResult` and `ClaudeLaunch.briefFile`/`allowedTools` in `server/claude/connection.ts`; `rulesFor`/`WorkflowRole` in `server/gates/builtin.ts`. Wire facts: `spikes/sdk-mcp/FINDINGS.md`, `spikes/role-brief/FINDINGS.md`.

## Global Constraints

- Only Sennit's code changes a task's status or a feature's phase, from what it observes. No tool sets status.
- Nothing AI-generated is written into the person's repo. Specs, tasks and reviews live under `~/.sennit/projects/<project-id>/features/<feature-id>/`. The only repo changes are the implementer's commits on `sennit/<slug>` in the worktree, plus the worktree metadata `git worktree add` writes.
- The project folder's branch and working tree are never switched or modified. In `project.path` Sennit only runs read-only git and `git worktree add`/`remove`.
- Never write effective rules (including `builtin:` rules) back into `settings.json`. Role rules come from `rulesFor(...)` at each gate callback.
- Nothing retries, nudges or resumes on its own. After a Sennit restart, a feature that had agent work in flight comes back **paused**.
- Workflow gate settings are read live at each gate point, never snapshotted into `feature.json`.
- JSON is written with `writeJsonAtomic`. Paths are built with `path` functions and compared with `samePath`.
- Tool names reach Claude as `mcp__sennit__<tool>`. Briefs name the full names.
- Single-file vitest runs start from `D:/projects/sennit` (upper-case `D:`). Never run `npm run build` (it writes the live `dist/`).
- Out of scope: all UI (plan 3), desktop notifications, the superpowers diff script and its check ticket.

## Review Focus

1. **A tool call from a session that is no longer the live one** (an old planner after Re-plan, an old implementer after Retry): Claude gets an error result and nothing changes. Test in Task 6.
2. **A Sennit restart mid-task:** the feature comes back paused, and Resume sends the standard message to the same session. A restart during preparing → needs you; Retry reuses the recorded worktree and never makes a second one. Tests in Tasks 6 and 11.
3. **The branch `sennit/<slug>` or the worktree folder already exists** (from an earlier, deleted feature): preparing stops with needs you naming the path. Nothing is reused or overwritten. Tests in Tasks 4 and 11.
4. **`turn.done` arrives while `finish_task`'s git check is still running:** it must not be read as "stopped without finishing". Test in Task 11.
5. **The task review gate changes mid-run** (e.g. `agent_then_human` → `off` while a reviewer works): the next gate point follows the new setting. Test in Task 7.

## Where this plan departs from the spec (small, on purpose)

- **The "commit your work" follow-up is `finish_task`'s error reply,** not a separate chat message. Claude reads it in the same turn and calls again. The second failure goes to needs you, as the spec says.
- **Review files are `reviews/<task-id>-<pass>-<round>.json`.** The pass is added because rounds restart after Request changes.
- **Workflow inbox cards are derived, not stored.** `featureAttention(view)` says whether a feature needs a plan review, a task review or you, and plan 3 renders that as a card. Tool gate cards from feature sessions carry `Decision.origin`.
- **A project with features can't be deleted** until its features are. The spec says their store folders are kept; this avoids features whose project is gone.

---

### Task 1: Shared workflow types and workflow settings

**Files:**
- Create: `shared/workflow.ts`
- Modify: `shared/types.ts` (`Settings.workflow`, `Snapshot.features`, two `ServerEvent`s, `Decision.origin`, `SessionSummary.workflow`, `NewSessionRequest.workflow`/`title`)
- Modify: `server/gates/builtin.ts` (import `WorkflowRole` from `shared/workflow.ts`, re-export it)
- Modify: `server/store/settings.ts` (`defaultSettings`, `validateSettings`, `loadSettings`)
- Modify: every fixture that builds a whole `Settings` or `Snapshot` (`web/src/**/*.test.tsx`, `web/src/store.test.ts`, `server/app.test.ts`, `server/http/routes.test.ts`, `server/sessions/manager.ts`'s users), so `npm run typecheck` passes. Add `workflow: defaultSettings().workflow` or `features: []`.
- Test: `shared/workflow.test.ts`, `server/store/settings.test.ts`

**Interfaces:**
- Produces, in `shared/workflow.ts`:
  ```ts
  export type WorkflowRole = 'requirements' | 'planning' | 'implementer' | 'reviewer'
  export type SessionKind = 'requirements' | 'planning' | 'implementer' | 'fixer' | 'reviewer'
  export const ROLE_OF: Record<SessionKind, WorkflowRole>          // fixer → implementer, others same
  export type SessionWorkflowTag = { featureId: string; taskId?: string; role: WorkflowRole; kind: SessionKind }

  export type PlanReviewGate = 'ask' | 'auto'
  export type TaskReviewGate = 'off' | 'agent' | 'human' | 'agent_then_human'
  export type WorkflowGates = { planReview: PlanReviewGate; taskReview: TaskReviewGate }
  export const DEFAULT_WORKFLOW_GATES: WorkflowGates               // { planReview: 'ask', taskReview: 'agent_then_human' }
  export type ProjectWorkflowSettings = { gates?: Partial<WorkflowGates>; setupCommand?: string }
  export type WorkflowSettings = { gates: WorkflowGates; projects: Record<string, ProjectWorkflowSettings> }
  export function workflowGatesFor(s: WorkflowSettings, projectId: string): WorkflowGates   // project override per field
  export function setupCommandFor(s: WorkflowSettings, projectId: string): string | undefined // trimmed; '' → undefined

  export type FeaturePhase = 'requirements' | 'planning' | 'plan_review' | 'preparing' | 'running' | 'done'
  export type TaskStatus = 'waiting' | 'implementing' | 'agent_review' | 'fixing' | 'your_review' | 'approved' | 'skipped' | 'needs_you'
  export type NeedsYouReason = 'review_limit' | 'nothing_committed' | 'session_failed' | 'stopped_without_finishing' | 'setup_failed'
  /** `retry` is what Retry starts: a fresh session of that kind, or the prepare / setup step again. */
  export type NeedsYou = { reason: NeedsYouReason; detail: string; retry: SessionKind | 'prepare' | 'setup' }

  export type ReviewIssue = { file: string; problem: string; severity: 'important' | 'minor' }
  export type ReviewRecord = { pass: number; round: number; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[]; at: string }
  export type ReviewSummary = { pass: number; round: number; result: 'clean' | 'issues'; important: number; minor: number; file: string }
  export type TaskSession = { sessionId: string; kind: 'implementer' | 'fixer' | 'reviewer'; pass: number; round: number; startHead: string; at: string }
  export type Task = {
    id: string; order: number; title: string; now: string; want: string; doneWhen: string; testFirst?: string
    areas: string[]; dependsOn: string[]
    status: TaskStatus; needsYou?: NeedsYou
    startCommit?: string; endCommit?: string
    /** Human review passes (1 at the start; +1 per Request changes). Agent review rounds within this pass. */
    pass: number; round: number
    sessions: TaskSession[]; reviews: ReviewSummary[]
    summary?: string; note?: string
  }
  /** The session the feature is waiting on. `sessionId` is unset between the start effect and `session_started`. */
  export type LiveSession = { kind: SessionKind; taskId?: string; sessionId?: string; startHead?: string; toolCalled: boolean; followUpSent: boolean }
  export type Paused = { resume: { kind: 'message'; sessionId: string } | { kind: 'start'; session: SessionKind; taskId?: string } | { kind: 'none' } }
  export type WorktreeInfo = { branch: string; path: string; sessionCwd: string; baseCommit: string }
  export type SetupRecord = { status: 'running' | 'ok' | 'failed'; command: string; output: string }
  export type Feature = {
    id: string; projectId: string; title: string; slug: string; createdAt: string; updatedAt: string
    phase: FeaturePhase; specVersion: number; tasksEdited: boolean
    requirementsSessionId?: string; planningSessionIds: string[]
    live?: LiveSession; paused?: Paused; blocked?: NeedsYou
    worktree?: WorktreeInfo; setup?: SetupRecord
  }
  export type FeatureView = Feature & { tasks: Task[]; gates: WorkflowGates }
  export type TaskEdit = { id?: string; title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas?: string[]; dependsOn?: string[] }
  export type FeatureAction =
    | { type: 'plan_it' } | { type: 'replan'; confirmReplace?: boolean } | { type: 'back_to_requirements' } | { type: 'start' }
    | { type: 'pause' } | { type: 'resume' } | { type: 'retry'; taskId?: string } | { type: 'continue_anyway' } | { type: 'nudge' }
    | { type: 'approve'; taskId: string } | { type: 'request_changes'; taskId: string; note: string } | { type: 'skip'; taskId: string }
    | { type: 'set_tasks'; tasks: TaskEdit[] }
  export type Attention = { kind: 'plan_review' | 'task_review' | 'needs_you'; taskId?: string; reason?: NeedsYouReason }
  export function featureAttention(f: FeatureView): Attention | undefined
  export type DiffLine = { kind: '+' | '-' | ' '; text: string }
  export type DiffFile = { path: string; oldPath?: string; status: 'added' | 'deleted' | 'modified' | 'renamed'; added: number; removed: number; binary: boolean; tooLarge: boolean; hunks: { header: string; lines: DiffLine[] }[] }
  ```
- `shared/types.ts`: `Settings.workflow: WorkflowSettings`; `Snapshot.features: FeatureView[]`; `ServerEvent` gains `{ type: 'feature.updated'; feature: FeatureView }` and `{ type: 'feature.removed'; featureId: string }`; `Decision.origin?: SessionWorkflowTag`; `SessionSummary.workflow?: SessionWorkflowTag`; `NewSessionRequest` gains `workflow?: SessionWorkflowTag; title?: string`.
- `featureAttention`, in priority order: `blocked` → needs_you (its reason). Phase `plan_review` → plan_review. The first task by `order` with status `needs_you` → needs_you with taskId and reason. Status `your_review` → task_review with taskId. Otherwise undefined. A paused feature still reports its attention.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/workflow.test.ts
it('project gates override the person per field', () => {
  const s: WorkflowSettings = { gates: DEFAULT_WORKFLOW_GATES, projects: { p: { gates: { taskReview: 'human' } } } }
  expect(workflowGatesFor(s, 'p')).toEqual({ planReview: 'ask', taskReview: 'human' })
  expect(workflowGatesFor(s, 'other')).toEqual(DEFAULT_WORKFLOW_GATES)
})
it('a blank setup command is none', () => {
  expect(setupCommandFor({ gates: DEFAULT_WORKFLOW_GATES, projects: { p: { setupCommand: '  ' } } }, 'p')).toBeUndefined()
})
it('attention: blocked, then plan review, then the first task needing you', () => {
  const v = view({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', status: 'waiting' })])
  expect(featureAttention(v)).toEqual({ kind: 'task_review', taskId: 't1' })
  expect(featureAttention({ ...v, blocked: { reason: 'setup_failed', detail: 'x', retry: 'setup' } })).toEqual({ kind: 'needs_you', reason: 'setup_failed' })
  expect(featureAttention(view({ phase: 'plan_review' }, []))).toEqual({ kind: 'plan_review' })
  expect(featureAttention(view({ phase: 'running' }, [task({ status: 'approved' })]))).toBeUndefined()
})
// server/store/settings.test.ts
it('workflow settings default, validate and survive a missing key', async () => {
  expect(defaultSettings().workflow).toEqual({ gates: { planReview: 'ask', taskReview: 'agent_then_human' }, projects: {} })
  const s = defaultSettings()
  expect(() => validateSettings({ ...s, workflow: { ...s.workflow, gates: { planReview: 'maybe', taskReview: 'off' } } })).toThrow(/planReview/)
  expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { gates: { taskReview: 'robots' } } } } })).toThrow(/taskReview/)
  expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { setupCommand: 7 } } } })).toThrow(/setupCommand/)
  const { workflow: _w, ...old } = s
  expect(validateSettings(old, { lenient: true }).workflow).toEqual(defaultSettings().workflow)
})
```
(`view`/`task` are small local builders that fill required fields.)

- [ ] **Step 2: Run to verify they fail** — `cd D:/projects/sennit && npx vitest run shared/workflow.test.ts server/store/settings.test.ts` → FAIL (module missing; no `workflow`).

- [ ] **Step 3: Implement** the types and helpers. In `validateSettings`, validate `workflow` like `launch`: missing → defaults. Unknown keys inside `workflow` are dropped. `gates` values must come from the enums. `projects.<id>.gates` is a partial with the same enums. `setupCommand` must be text. `loadSettings` merges `workflow` over the default. Then update the fixtures until `npm run typecheck` is clean.

- [ ] **Step 4: Run the tests** → PASS; `npm run typecheck` → clean; `npm test` → all pass.

- [ ] **Step 5: Commit** — `git commit -m "feat: shared workflow types and workflow gate settings"`

---

### Task 2: Task validation and editing

**Files:**
- Create: `server/workflow/tasks.ts`
- Test: `server/workflow/tasks.test.ts`

**Interfaces:**
- Consumes: `Task`, `TaskEdit` from Task 1.
- Produces:
  ```ts
  export const MAX_TASKS = 50
  export const MAX_FIELD_CHARS = 4000      // now/want/doneWhen/testFirst; title ≤ 200
  /** The planner's input: tasks in run order; `key` is the planner's own label, used in dependsOn. */
  export type PlannedTask = { key: string; title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas?: string[]; dependsOn?: string[] }
  export function validatePlan(input: unknown): { ok: true; tasks: Task[] } | { ok: false; errors: string[] }
  export function editTasks(current: Task[], edits: unknown): { ok: true; tasks: Task[] } | { ok: false; errors: string[] }
  ```
- `validatePlan` builds fresh tasks with ids `t1..tn` and `order` `1..n` in input order. It maps `dependsOn` keys to ids. Each task starts as `status: 'waiting', pass: 1, round: 0, sessions: [], reviews: [], areas: [] if absent`. Errors (all collected, one line each, naming the task by its 1-based number and title): not an array or empty (`Give at least one task.`); more than `MAX_TASKS`; a missing or blank `key`, `title`, `want` or `doneWhen`; a duplicate key; a field over its limit; a `dependsOn` key that no task has; a dependency on itself or on a later task: `Task 3 "X" depends on "Y", which does not come before it. Put dependencies first.` That ordering rule also rules out cycles, so there is no separate cycle check.
- `editTasks`: "Locked" means status `approved`, `skipped`, `implementing`, `agent_review`, `fixing` or `your_review`. The edited list must start with every locked task, in its current order, with `title/now/want/doneWhen/testFirst/areas/dependsOn` unchanged (`Task "X" is locked: it has started.`). A `needs_you` task must come right after them; its text may change. `waiting` tasks may change, move or be deleted. An edit without `id` is a new task, given id `t<highest number + 1>`. An unknown id is an error. Run state (status, commits, sessions, reviews, summary, note) is carried over by id. Then the same field, dependency and order checks as `validatePlan` run (dependsOn holds ids here), and `order` is renumbered.

- [ ] **Step 1: Write the failing tests**

```ts
const planned = (over: Partial<PlannedTask> = {}): PlannedTask => ({ key: 'a', title: 'A', now: 'n', want: 'w', doneWhen: 'd', ...over })
it('builds tasks with Sennit ids and mapped dependencies', () => {
  const r = validatePlan([planned({ key: 'x' }), planned({ key: 'y', title: 'B', dependsOn: ['x'] })])
  expect(r).toMatchObject({ ok: true, tasks: [{ id: 't1', order: 1, status: 'waiting', pass: 1, round: 0 }, { id: 't2', dependsOn: ['t1'] }] })
})
it('collects every error', () => {
  const r = validatePlan([planned({ key: 'x', want: '' }), planned({ key: 'x', dependsOn: ['nope'] })])
  expect(r.ok).toBe(false)
  expect((r as { errors: string[] }).errors).toEqual(expect.arrayContaining([
    expect.stringMatching(/Task 1 .*want/), expect.stringMatching(/duplicate key "x"/i), expect.stringMatching(/"nope"/),
  ]))
})
it('rejects a dependency on a later task (and so any cycle)', () => {
  const r = validatePlan([planned({ key: 'a', dependsOn: ['b'] }), planned({ key: 'b', title: 'B' })])
  expect(r).toMatchObject({ ok: false, errors: [expect.stringMatching(/does not come before it/)] })
})
it('rejects an empty plan', () => expect(validatePlan([])).toEqual({ ok: false, errors: ['Give at least one task.'] }))

describe('editTasks', () => {
  const base = () => (validatePlan([planned({ key: 'a' }), planned({ key: 'b', title: 'B' }), planned({ key: 'c', title: 'C' })]) as { tasks: Task[] }).tasks
  const asEdit = (t: Task): TaskEdit => ({ id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, areas: t.areas, dependsOn: t.dependsOn })
  it('reorders, edits, deletes waiting tasks and adds new ones', () => {
    const [a, b, c] = base()
    const r = editTasks([a, b, c], [asEdit(a), { ...asEdit(c), title: 'C2' }, { title: 'New', now: 'n', want: 'w', doneWhen: 'd' }])
    expect(r).toMatchObject({ ok: true, tasks: [{ id: 't1', order: 1 }, { id: 't3', title: 'C2', order: 2 }, { id: 't4', order: 3, status: 'waiting' }] })
  })
  it('keeps locked tasks as they are and first', () => {
    const [a, b] = base()
    a.status = 'approved'
    expect(editTasks([a, b], [asEdit(b), asEdit(a)])).toMatchObject({ ok: false })
    expect(editTasks([a, b], [{ ...asEdit(a), want: 'changed' }, asEdit(b)])).toMatchObject({ ok: false, errors: [expect.stringMatching(/locked/)] })
  })
  it('lets you change the text of the task that needs you, keeping its run record', () => {
    const [a, b] = base()
    a.status = 'needs_you'; a.startCommit = 'abc'
    expect(editTasks([a, b], [{ ...asEdit(a), want: 'clearer' }, asEdit(b)])).toMatchObject({ ok: true, tasks: [{ want: 'clearer', status: 'needs_you', startCommit: 'abc' }, {}] })
  })
})
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/tasks.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement** `validatePlan` and `editTasks`, sharing one private `checkList(tasks: Task[], name: (i) => string): string[]` for the field, dependency and order checks.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: validate and edit workflow tasks"`

---

### Task 3: The feature store

**Files:**
- Create: `server/workflow/store.ts`
- Modify: `server/paths.ts` (`featureDir`, `worktreeDir`)
- Test: `server/workflow/store.test.ts`

**Interfaces:**
- Consumes: `Feature`, `Task`, `ReviewRecord` (Task 1); `readJson`, `writeJsonAtomic`.
- Produces:
  ```ts
  // paths.ts
  export function featureDir(home: string, projectId: string, featureId: string): string  // <home>/projects/<pid>/features/<fid>
  export function worktreeDir(home: string, projectId: string, slug: string): string      // <home>/worktrees/<pid>/<slug>
  // store.ts
  export function slugify(title: string): string   // lower-case a-z0-9 runs joined by '-', trimmed of '-', ≤ 40 chars; '' → 'feature'
  export class FeatureStore {
    constructor(home: string)
    loadAll(): Promise<{ feature: Feature; tasks: Task[] }[]>  // a folder that can't be read is skipped with one console.warn
    create(feature: Feature, startText: string): Promise<void> // feature.json, tasks.json ([]), start.md
    save(feature: Feature, tasks: Task[]): Promise<void>       // feature.json then tasks.json, both atomic
    saveSpec(feature: Feature, markdown: string): Promise<number>  // new version = feature.specVersion + 1; an existing spec.md is first renamed spec.<old>.md
    readSpec(feature: Feature, version?: number): Promise<string | undefined>
    readStart(feature: Feature): Promise<string>               // '' when missing
    writeReview(feature: Feature, taskId: string, review: ReviewRecord): Promise<string>  // returns the file name `<taskId>-<pass>-<round>.json` under reviews/
    readReviews(feature: Feature, taskId: string): Promise<ReviewRecord[]>  // sorted by pass then round
    remove(feature: Feature): Promise<void>                    // the feature's folder, recursively
  }
  ```
- `saveSpec` does not change `feature`. The caller sets `specVersion` from the return value, through the machine.

- [ ] **Step 1: Write the failing tests**

```ts
it('slugifies titles', () => {
  expect(slugify('Add CSV export (v2)!')).toBe('add-csv-export-v2')
  expect(slugify('日本語')).toBe('feature')
  expect(slugify('x'.repeat(60))).toHaveLength(40)
})
it('creates, saves and loads a feature with its tasks', async () => {
  const store = new FeatureStore(home)
  await store.create(feature, 'From Jira: ...')
  await store.save({ ...feature, phase: 'planning' }, [task])
  expect(await store.loadAll()).toEqual([{ feature: { ...feature, phase: 'planning' }, tasks: [task] }])
  expect(await store.readStart(feature)).toBe('From Jira: ...')
})
it('keeps earlier spec versions', async () => {
  expect(await store.saveSpec(feature, 'one')).toBe(1)
  expect(await store.saveSpec({ ...feature, specVersion: 1 }, 'two')).toBe(2)
  const f2 = { ...feature, specVersion: 2 }
  expect(await store.readSpec(f2)).toBe('two')
  expect(await store.readSpec(f2, 1)).toBe('one')
})
it('skips a feature folder whose JSON is broken', async () => {
  await fs.writeFile(path.join(featureDir(home, feature.projectId, feature.id), 'feature.json'), '{')
  expect(await new FeatureStore(home).loadAll()).toEqual([])
})
it('writes and reads reviews in order', async () => { /* writeReview p1 r2, then p1 r1 → readReviews → rounds [1, 2] */ })
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/store.test.ts` → FAIL.

- [ ] **Step 3: Implement.** `loadAll` walks `projects/*/features/*`. Text files are written with `fs.writeFile` (mode `PRIVATE_FILE`) after `mkdir` with `PRIVATE_DIR`.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: feature store under ~/.sennit/projects"`

---

### Task 4: Worktrees, `.worktreeinclude`, setup and diffs from git

**Files:**
- Create: `server/workflow/worktree-include.ts`, `server/workflow/git.ts`
- Test: `server/workflow/worktree-include.test.ts`, `server/workflow/git.test.ts`

**Interfaces:**
- Consumes: `WorktreeInfo` (Task 1), `killTree` (`server/claude/kill-tree.ts`).
- Produces:
  ```ts
  // worktree-include.ts — .gitignore syntax: blank and # lines skipped, `!` negates (last match wins), trailing `/` = directories only,
  // a leading or middle `/` anchors to the root, `*` and `?` never cross `/`, `**` crosses, `[...]` classes.
  export type IncludeRules = { matches(relPath: string, isDir: boolean): boolean; reaches(dirRelPath: string): boolean }
  export function parseIncludes(text: string): IncludeRules
  // git.ts
  export class WorktreeExists extends Error {}   // message names the branch or the folder
  export type GitOps = {
    head(dir: string): Promise<string>
    isClean(dir: string): Promise<boolean>        // `git status --porcelain` is empty
    createWorktree(o: { projectPath: string; gitRoot: string; worktreePath: string; branch: string }): Promise<WorktreeInfo>
    copyIncludes(gitRoot: string, worktreeRoot: string): Promise<string[]>   // relative paths copied (dirs end with '/')
    runSetup(command: string, cwd: string, o?: { timeoutMs?: number }): { done: Promise<{ ok: boolean; output: string }>; cancel(): void }
    diff(dir: string, from: string, to: string): Promise<string>
    removeWorktree(gitRoot: string, worktreePath: string): Promise<void>
  }
  export const git: GitOps
  export const SETUP_TIMEOUT_MS = 15 * 60_000
  export const SETUP_OUTPUT_CHARS = 64_000   // keep the tail
  ```
- `reaches(dir)` answers whether a wholly ignored directory must be looked inside, as Claude Code does (https://code.claude.com/docs/en/worktrees, "Copy gitignored files into worktrees"). A pattern without a `/` counts as `**/<pattern>`. For a `**/` pattern, the directory is reached when the first name after `**/` matches one of the directory's own path segments. For an anchored pattern, it is reached when the pattern's leading segments can match the directory's segments (`**` matches anything). Example: `**/.claude/skills/*.md` reaches `.claude/`; `**/config.json` does not reach `vendor/`; `vendor/**/config.json` does.
- `copyIncludes`: no `<gitRoot>/.worktreeinclude` → `[]`. Otherwise list ignored entries with `git ls-files -z --others --ignored --exclude-standard --directory` (directories end in `/`). An ignored **file** is copied when `matches(file, false)`. An ignored **directory** is copied whole when `matches(dir, true)`. Otherwise, if `reaches(dir)`, its files are listed with `git ls-files -z --others --ignored --exclude-standard -- <dir>` and each is copied when it `matches`. Copy with `fs.cp(src, dst, { recursive: true, force: false, errorOnExist: false })`. Tracked files are never listed, so never copied.
- `createWorktree`: refuse with `WorktreeExists` if `git rev-parse --verify --quiet refs/heads/<branch>` succeeds, or if `worktreePath` exists. Otherwise `baseCommit = head(projectPath)`, then `mkdir -p dirname(worktreePath)` and `git worktree add -b <branch> <worktreePath> <baseCommit>` (cwd `projectPath`). `sessionCwd = path.join(worktreePath, path.relative(gitRoot, projectPath))`. Copying includes is the caller's step.
- `runSetup` runs `spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32' })` and collects stdout and stderr together (the tail is kept to `SETUP_OUTPUT_CHARS`). Exit 0 → ok. A non-zero exit, a spawn error or a timeout → not ok, with the reason as the output's last line. `cancel()` → `killTree(pid)`.
- `diff` = `git -c core.quotepath=false diff --no-color --no-ext-diff -M <from> <to>`, `maxBuffer` 64 MiB.
- `removeWorktree` = `git worktree remove <path>` (no `--force`: a dirty worktree fails, with git's message).

- [ ] **Step 1: Write the failing tests**

```ts
// worktree-include.test.ts
it.each([
  ['.env', '.env', false, true], ['.env', 'app/.env', false, true], ['/.env', 'app/.env', false, false],
  ['config/secrets.json', 'config/secrets.json', false, true], ['*.local', 'a/b.local', false, true],
  ['build/', 'build', true, true], ['build/', 'build', false, false],
])('%s matches %s (dir %s): %s', (pattern, p, isDir, expected) => expect(parseIncludes(pattern).matches(p, isDir)).toBe(expected))
it('negation: last match wins', () => expect(parseIncludes('*.env\n!prod.env').matches('prod.env', false)).toBe(false))
it('reaches into ignored directories only as Claude Code does', () => {
  expect(parseIncludes('**/.claude/skills/*.md').reaches('.claude')).toBe(true)
  expect(parseIncludes('**/config.json').reaches('vendor')).toBe(false)
  expect(parseIncludes('vendor/**/config.json').reaches('vendor')).toBe(true)
  expect(parseIncludes('.env').reaches('node_modules')).toBe(false)
})

// git.test.ts — a temp repo: tracked a.txt, .gitignore "*.env\nnode_modules/\n.claude/", ignored x.env, node_modules/p/config.json, .claude/skills/s.md
it('creates the branch and worktree from HEAD, in the matching subfolder', async () => {
  const info = await git.createWorktree({ projectPath: path.join(repo, 'pkg'), gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
  expect(info).toEqual({ branch: 'sennit/csv', path: wt, sessionCwd: path.join(wt, 'pkg'), baseCommit: await git.head(repo) })
  expect(await currentBranch(repo)).toBe('main')   // the project's checkout is untouched
})
it('refuses an existing branch or folder', async () => {
  await run('git', ['branch', 'sennit/csv'], { cwd: repo })
  await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })).rejects.toThrow(WorktreeExists)
  await fs.mkdir(wt2, { recursive: true })
  await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt2, branch: 'sennit/other' })).rejects.toThrow(/already exists/)
})
it('copies ignored files that .worktreeinclude names, never tracked ones', async () => {
  await fs.writeFile(path.join(repo, '.worktreeinclude'), '*.env\na.txt\n**/config.json\n**/.claude/skills/*.md\n')
  // ...createWorktree...
  expect((await git.copyIncludes(repo, wt)).sort()).toEqual(['.claude/skills/s.md', 'x.env'])
})
it('isClean and head see commits and edits', async () => { /* edit → false; commit → true and head changed */ })
it('runSetup reports output and failure', async () => {
  expect(await git.runSetup('node -e "console.log(42)"', repo).done).toEqual({ ok: true, output: expect.stringContaining('42') })
  expect((await git.runSetup('node -e "process.exit(3)"', repo).done).ok).toBe(false)
})
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/worktree-include.test.ts server/workflow/git.test.ts` → FAIL.

- [ ] **Step 3: Implement.** Compile each pattern to a `RegExp` once in `parseIncludes`. Every git call uses `execFile('git', args, { cwd, timeout, maxBuffer })` and turns a failure into an `Error` carrying git's stderr. Make the test repo with `git init -q -b main` and `-c user.name=t -c user.email=t@example.invalid` on commits.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: feature worktrees with .worktreeinclude and a setup command"`

---

### Task 5: Parse a unified diff

**Files:**
- Create: `server/workflow/diff.ts`
- Test: `server/workflow/diff.test.ts`

**Interfaces:**
- Consumes: `DiffFile` (Task 1).
- Produces: `export const MAX_FILE_LINES = 2000` and `export function parseDiff(text: string, maxFileLines = MAX_FILE_LINES): DiffFile[]`.
- One `DiffFile` per `diff --git` block. Path names come from `rename from`/`rename to`, then from `--- a/…`/`+++ b/…` (`/dev/null` means added or deleted). For binary or mode-only blocks they come from the `diff --git a/X b/Y` header. `Binary files … differ` → `binary: true`, no hunks. `added`/`removed` count `+`/`-` lines. A file with more than `maxFileLines` hunk lines → `tooLarge: true`, `hunks: []`, counts kept. `\ No newline at end of file` lines are skipped.

- [ ] **Step 1: Write the failing tests** — take the fixtures from a real temp repo (as in Task 4) so the format is git's own: a modified file with two hunks; an added and a deleted file; a rename with an edit (`-M`); a binary file (a PNG's bytes); a file over the limit (`parseDiff(text, 5)`).

```ts
expect(files.find((f) => f.path === 'b.txt')).toMatchObject({ status: 'renamed', oldPath: 'a.txt', added: 1, removed: 1 })
expect(files.find((f) => f.path === 'img.png')).toMatchObject({ binary: true, hunks: [] })
expect(parseDiff(big, 5)[0]).toMatchObject({ tooLarge: true, hunks: [], added: 10 })
expect(files.find((f) => f.path === 'm.txt')!.hunks.map((h) => h.header)).toEqual([expect.stringMatching(/^@@ -1,/), expect.stringMatching(/^@@ -20,/)])
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/diff.test.ts` → FAIL.

- [ ] **Step 3: Implement** `parseDiff` as a line scanner.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: parse git diffs for the review view"`

---

### Task 6: The state machine — before the run, sessions, pause and restart

**Files:**
- Create: `server/workflow/machine.ts`
- Test: `server/workflow/machine.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `ToolResult` (type only) from `server/claude/connection.ts`.
- Produces (Task 7 adds to the same `step`):
  ```ts
  export type MachineState = { feature: Feature; tasks: Task[] }
  /** Read by the runner just before the event is applied. `head` and `clean` are set once the feature has a worktree. */
  export type Ctx = { now: string; gates: WorkflowGates; head?: string; clean?: boolean }
  export type MachineEvent =
    | { type: 'action'; action: Exclude<FeatureAction, { type: 'set_tasks' }> }
    | { type: 'session_started'; sessionId: string }
    | { type: 'session_failed'; sessionId?: string; error: string }    // no sessionId: the create itself failed
    | { type: 'turn_ended'; sessionId: string }
    | { type: 'spec_saved'; sessionId: string; version: number }
    | { type: 'tasks_saved'; sessionId: string; tasks: Task[] }
    | { type: 'task_finished'; sessionId: string; summary: string }
    | { type: 'review_reported'; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[] }
    | { type: 'worktree_ready'; worktree: WorktreeInfo; setupCommand?: string }
    | { type: 'setup_finished'; ok: boolean; output: string }
    | { type: 'prepare_failed'; error: string }
    | { type: 'restarted' }
  export type Effect =
    | { kind: 'start_session'; session: SessionKind; taskId?: string }
    | { kind: 'send'; sessionId: string; text: string }
    | { kind: 'interrupt'; sessionId: string }
    | { kind: 'prepare' }                 // create the worktree (or reuse feature.worktree), copy includes, then setup
    | { kind: 'run_setup' }
    | { kind: 'write_review'; taskId: string; review: ReviewRecord }
  /** `error`: the action is refused (nothing changed). `reply`: what a tool call returns to Claude. */
  export type StepResult = { state: MachineState; effects: Effect[]; reply?: ToolResult; error?: string }
  export function step(state: MachineState, event: MachineEvent, ctx: Ctx): StepResult
  export const RESUME_TEXT = 'Sennit paused you; carry on with the task.'
  export const NOT_LIVE = 'This session is no longer the active one for this step in Sennit. Stop here.'
  export const STOPPED_DETAIL = 'Claude stopped without finishing'
  export function nudgeText(kind: SessionKind): string   // `Please finish by calling mcp__sennit__<tool>.` (tool of ROLE_OF[kind])
  ```
- `step` is pure: it clones its input (`structuredClone`) and sets `feature.updatedAt = ctx.now` whenever anything changed.
- **`begin(kind, taskId?)`** (internal, also used by Task 7). If `feature.paused` → set `paused.resume = { kind: 'start', session: kind, taskId }`, `live = undefined`, no effect. Otherwise → `live = { kind, taskId, startHead: ctx.head, toolCalled: false, followUpSent: false }`, effect `start_session`.
- **`needYou(reason, detail, retry)`** (internal): with `live.taskId` → that task's `status = 'needs_you'`, `needsYou = {…}`; else `feature.blocked = {…}`. `live` is kept, so a reply in the chat can still finish the step.
- **Tool events** (`spec_saved`, `tasks_saved`, `task_finished`, `review_reported`) whose `sessionId` is not `live.sessionId` → `reply: { ok: false, error: NOT_LIVE }`, nothing changes. An accepted tool event sets `live.toolCalled = true` and clears that step's `needsYou`/`blocked`.

Transitions in this task:

| Phase | Event | Result |
|---|---|---|
| any | `session_started` with `live` and no `live.sessionId` | `live.sessionId` set. `requirements` → `requirementsSessionId`. `planning` → appended to `planningSessionIds`. Task kinds → push `TaskSession { kind, pass, round, startHead: live.startHead!, at }`. Any other `session_started` is ignored. |
| any | `session_failed` for the live session (or no id while `live.sessionId` is unset) | kind `requirements` → ignored (it's a chat; the person resends). Else `needYou('session_failed', error, live.kind)`. If paused → `paused.resume = { kind: 'none' }`. Ignored if that step already needs you. |
| any | `turn_ended` for the live session, `!toolCalled`, not paused, kind ≠ `requirements` | `needYou('stopped_without_finishing', STOPPED_DETAIL, live.kind)`. Ignored otherwise, including when already needing you. |
| requirements | `spec_saved` (live = requirements) | `specVersion = version`; reply `Spec saved as version <n>. The person moves on with Plan it when ready; you can keep talking and save again.` `toolCalled` goes back to false (the chat continues). |
| other | `spec_saved` | reply error `The spec can't change now: the feature is <phase>. Ask the person to go back to requirements first.` |
| requirements | `plan_it` | needs `specVersion > 0`, else error `Save a spec first.` → phase `planning`, `begin('planning')`. |
| planning | `tasks_saved` | `tasks = event.tasks`, `tasksEdited = false`, `live = undefined`. If `gates.planReview === 'auto'` → phase `preparing`, effect `prepare`; else phase `plan_review`. Reply `Saved <n> tasks. Stop here.` |
| planning, plan_review | `replan` | if tasks exist and `tasksEdited` and not `confirmReplace` → error `You've edited the tasks. Confirm to replace them.` Else: interrupt the live planner (if it has a sessionId and is not done), `blocked = undefined`, phase `planning`, `begin('planning')`. |
| planning, plan_review | `back_to_requirements` | interrupt the live planner as above. Phase `requirements`, `blocked = undefined`, `live = { kind: 'requirements', sessionId: requirementsSessionId, toolCalled: false, followUpSent: false }`. |
| plan_review | `start` | needs at least one task → phase `preparing`, effect `prepare`. |
| preparing | `worktree_ready` | `worktree` set. With `setupCommand` → `setup = { status: 'running', command, output: '' }`, effect `run_setup`. Without → phase `running`, start the next task (Task 7's `next`). |
| preparing | `setup_finished` | ok → `setup.status = 'ok'`, output stored, phase `running`, `next`. Not ok → `setup.status = 'failed'`, `blocked = { reason: 'setup_failed', detail: <last 20 lines of output>, retry: 'setup' }`. |
| preparing | `prepare_failed` | `blocked = { reason: 'setup_failed', detail: error, retry: 'prepare' }`. |
| preparing (blocked) | `retry` (no taskId) | `blocked = undefined`. Effect `prepare` or `run_setup`, per `blocked.retry`. |
| preparing (blocked, retry `setup`) | `continue_anyway` | `blocked = undefined`, phase `running`, `next`. |
| planning (blocked) | `retry` | `blocked = undefined`, `begin('planning')`. |
| planning, running | `pause` (not paused) | If `live` has no sessionId → error `Sennit is starting a session; try again in a moment.` If `live.sessionId` and not `toolCalled` → effect `interrupt`, `paused = { resume: { kind: 'message', sessionId } }`. Else `paused = { resume: { kind: 'none' } }`. |
| other | `pause` | error `Only a planning or running feature can be paused.` |
| any (paused) | `resume` | `message` → effect `send(sessionId, RESUME_TEXT)`, `live.toolCalled = false`. `start` → `paused = undefined` first, then `begin(session, taskId)`. `none` → nothing. Always `paused = undefined`. |
| planning, running | `restarted` | If `live.sessionId` and not `toolCalled` → `paused = { resume: { kind: 'message', sessionId } }`. If `live` has no sessionId → `paused = { resume: { kind: 'start', session: live.kind, taskId } }`, `live = undefined`. A feature already paused stays as it is. |
| preparing | `restarted` | `setup.status` `running` → `failed`. `blocked = { reason: 'setup_failed', detail: 'Sennit restarted while preparing the worktree.', retry: 'prepare' }` (unless already blocked). |
| any | `nudge` | needs `live.sessionId` and the live step needing you with `stopped_without_finishing` → effect `send(sessionId, nudgeText(live.kind))`. Else error `Nothing to nudge.` |
| — | any other action in the wrong phase | error `<action> isn't possible while the feature is <phase>.` |

- [ ] **Step 1: Write the failing tests** — one `it` per table row, plus the Review Focus case. Use builders `feat(over)`/`ctx(over)` (gates default `ask`/`agent_then_human`, `now` fixed).

```ts
it('ignores a tool call from a session that is no longer live (Review Focus 1)', () => {
  const s = state({ phase: 'planning', live: live({ kind: 'planning', sessionId: 'new' }) })
  const r = step(s, { type: 'tasks_saved', sessionId: 'old', tasks: [task()] }, ctx())
  expect(r.reply).toEqual({ ok: false, error: NOT_LIVE })
  expect(r.state).toEqual(s)
})
it('plan it starts a planner; tasks saved waits at the plan review gate', () => {
  const a = step(state({ phase: 'requirements', specVersion: 1 }), { type: 'action', action: { type: 'plan_it' } }, ctx())
  expect(a.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
  const b = step(a.state, { type: 'session_started', sessionId: 'p1' }, ctx())
  expect(b.state.feature.planningSessionIds).toEqual(['p1'])
  const c = step(b.state, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()] }, ctx())
  expect(c.state.feature.phase).toBe('plan_review')
  expect(c.reply).toEqual({ ok: true, text: 'Saved 1 tasks. Stop here.' })
})
it('auto plan review goes straight to preparing', () => { /* gates.planReview 'auto' → phase preparing, effects [{kind:'prepare'}] */ })
it('a planner that stops without save_tasks needs you; a later save_tasks from it still counts', () => {
  // turn_ended → blocked.reason 'stopped_without_finishing', retry 'planning'; then tasks_saved from the same session → blocked cleared, phase plan_review
})
it('re-plan asks before replacing hand-edited tasks', () => { /* tasksEdited true, no confirm → error; confirmReplace → begin planning */ })
it('pause interrupts the live session; resume sends the standard message to it', () => {
  const p = step(running('s1'), { type: 'action', action: { type: 'pause' } }, ctx())
  expect(p.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }])
  expect(step(p.state, { type: 'turn_ended', sessionId: 's1' }, ctx()).state).toEqual(p.state)   // the interrupt's turn end is not a stop
  expect(step(p.state, { type: 'action', action: { type: 'resume' } }, ctx()).effects).toEqual([{ kind: 'send', sessionId: 's1', text: RESUME_TEXT }])
})
it('restart pauses agent work and blocks a half-made worktree (Review Focus 2)', () => {
  expect(step(running('s1'), { type: 'restarted' }, ctx()).state.feature.paused).toEqual({ resume: { kind: 'message', sessionId: 's1' } })
  const prep = step(state({ phase: 'preparing', setup: { status: 'running', command: 'npm i', output: '' } }), { type: 'restarted' }, ctx())
  expect(prep.state.feature.blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
  expect(step(prep.state, { type: 'action', action: { type: 'retry' } }, ctx()).effects).toEqual([{ kind: 'prepare' }])
})
it('setup failure offers retry and continue anyway', () => { /* setup_finished ok:false → blocked retry 'setup'; continue_anyway → phase running + start_session implementer t1 */ })
```
(`running(sessionId)` = phase `running`, task `t1` `implementing`, live implementer with that session.)

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/machine.test.ts` → FAIL.

- [ ] **Step 3: Implement `step`** with one handler per event type, plus `begin`, `needYou` and a stub `next()` that Task 7 fills in. For this task the stub starts the first waiting task's implementer (status `implementing`, `startCommit ??= ctx.head`), or sets phase `done` when none is left.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: workflow state machine up to the run, with pause and restart"`

---

### Task 7: The state machine — the task runner

**Files:**
- Modify: `server/workflow/machine.ts`
- Test: `server/workflow/machine.test.ts`

**Interfaces:**
- Consumes: Task 6's `step`, `begin`, `needYou`.
- Produces: the task transitions below, plus these exported reply texts:
  ```ts
  export const REVIEW_ROUND_LIMIT = 3
  export const NO_COMMITS = 'Sennit found no new commits since you started. Commit your work on the current branch, then call mcp__sennit__finish_task again.'
  export const DIRTY = 'Sennit found uncommitted changes in the working tree. Commit them (or remove what should not be kept), then call mcp__sennit__finish_task again.'
  export const HANDED_TO_PERSON = 'Sennit has asked the person to look at this. Stop here.'
  export const FINISHED_REPLY = 'Thanks. Sennit has your summary and takes it from here. Stop here.'
  export const REVIEW_REPLY = 'Review recorded. Stop here.'
  ```

Definitions (internal):
- **`next()`**: the first task by `order` with status `waiting` → `status = 'implementing'`, `startCommit ??= ctx.head`, `begin('implementer', id)`. None left → phase `done`, `live = undefined`.
- **`afterWork(task)`**, by `ctx.gates.taskReview`: `agent` or `agent_then_human` → `startReview`. `human` → `status = 'your_review'`, `live = undefined`. `off` → `approve(task)`.
- **`startReview(task)`**: `round += 1`, `status = 'agent_review'`, `begin('reviewer', id)`.
- **`approve(task)`**: `status = 'approved'`, `endCommit = ctx.head`, `needsYou = undefined`, `live = undefined`, then `next()`.

| Task state | Event | Result |
|---|---|---|
| implementing / fixing (live implementer or fixer) | `task_finished` | `summary` stored. If `ctx.head !== live.startHead && ctx.clean` → reply `FINISHED_REPLY`, then `afterWork`. If not, and `!followUpSent` → `followUpSent = true`, `toolCalled = false`, reply error `NO_COMMITS` (no new commits) or `DIRTY` (commits but a dirty tree). If not, and `followUpSent` → `needYou('nothing_committed', 'Nothing was committed' \| 'Uncommitted changes were left', live.kind)`, reply ok `HANDED_TO_PERSON`. |
| agent_review (live reviewer) | `review_reported` | effect `write_review` with `{ pass, round, sessionId, result, issues, at: ctx.now }`. Push a `ReviewSummary` (`file` = `<id>-<pass>-<round>.json`). Reply `REVIEW_REPLY`. If any issue is `important`: `round >= REVIEW_ROUND_LIMIT` → `needYou('review_limit', 'Three agent reviews in a row found important issues', 'reviewer')`; otherwise `status = 'fixing'`, `begin('fixer', id)`. With no important issues (minor ones count as clean): taskReview `agent_then_human` or `human` → `your_review`, `live = undefined`. `agent` or `off` → `approve`. |
| your_review / needs_you | `approve` | `approve(task)` (this is also "Approve anyway"). |
| your_review / needs_you | `request_changes` (note trimmed non-empty, else error `Say what should change.`) | interrupt the live session if it has one and hasn't called its tool. `pass += 1`, `round = 0`, `note = note`, `needsYou = undefined`, `status = 'implementing'`, `begin('implementer', id)` (its startHead = `ctx.head`). |
| your_review / needs_you | `skip` | interrupt as above. `status = 'skipped'`, `endCommit = ctx.head`, `needsYou = undefined`, `live = undefined`, `next()`. |
| needs_you | `retry` (`taskId`) | interrupt as above. Retry `reviewer` → `round = 0`, then `startReview`. `implementer`/`fixer` → `status` `implementing`/`fixing`, `begin(kind, id)`. `needsYou = undefined`. |
| any other status | `approve` / `request_changes` / `skip` / `retry` | error `Task <id> is <status>; that isn't possible now.` Unknown taskId → error `Unknown task <id>.` |

- [ ] **Step 1: Write the failing tests**

```ts
it('a clean implementer hands over to the agent reviewer, then to you', () => {
  let s = runningAfterStart('s1', { head: 'c0' })                       // task t1 implementing, live startHead c0
  let r = step(s, { type: 'task_finished', sessionId: 's1', summary: 'did it' }, ctx({ head: 'c1', clean: true }))
  expect(r.reply).toEqual({ ok: true, text: FINISHED_REPLY })
  expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 1, summary: 'did it' })
  expect(r.effects).toEqual([{ kind: 'start_session', session: 'reviewer', taskId: 't1' }])
  r = step(started(r.state, 'rv1'), { type: 'review_reported', sessionId: 'rv1', result: 'clean', issues: [{ file: 'a', problem: 'nit', severity: 'minor' }] }, ctx({ head: 'c1' }))
  expect(r.state.tasks[0].status).toBe('your_review')
  expect(r.state.tasks[0].reviews[0]).toMatchObject({ result: 'clean', important: 0, minor: 1 })
})
it('nothing committed: one error reply, then needs you', () => {
  const s = runningAfterStart('s1', { head: 'c0' })
  const a = step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'c0', clean: true }))
  expect(a.reply).toEqual({ ok: false, error: NO_COMMITS })
  const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'c0', clean: true }))
  expect(b.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'nothing_committed', retry: 'implementer' } })
})
it('three reviews with important issues stop and ask', () => { /* rounds 1..3 issues → fixer, fixer, then needs_you review_limit; retry → round 1 reviewer */ })
it('request changes starts a fresh implementer with the note and resets rounds', () => { /* pass 2, round 0, note set, start_session implementer */ })
it('approve records the end commit and starts the next task from it', () => {
  // t1 your_review, t2 waiting; approve at head c5 → t1 approved endCommit c5; t2 implementing startCommit c5; effect start implementer t2
})
it('the last approval finishes the feature', () => { /* phase done, no effects */ })
it('follows a gate change made mid-run (Review Focus 5)', () => {
  // t1 agent_review under agent_then_human; reviewer reports clean with ctx gates taskReview 'off' → t1 approved, next task started
})
it('task review off approves straight after the commit check', () => { /* gates off: task_finished → approved, next */ })
it('skip moves on and keeps the commits', () => { /* needs_you → skipped, endCommit = head, next */ })
```

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement** the handlers, and replace Task 6's `next()` stub.

- [ ] **Step 4: Run the tests** → PASS (Task 6's tests too).

- [ ] **Step 5: Commit** — `git commit -m "feat: workflow state machine runs tasks through review"`

---

### Task 8: Each role's Sennit tools

**Files:**
- Create: `server/workflow/tools.ts`
- Test: `server/workflow/tools.test.ts`

**Interfaces:**
- Consumes: `SennitTool` (connection.ts), `WorkflowRole`, `ReviewIssue`, `PlannedTask` (Task 2).
- Produces:
  ```ts
  export const ROLE_TOOLS: Record<WorkflowRole, readonly string[]>   // requirements: save_spec; planning: save_tasks; implementer: finish_task; reviewer: report_review
  export function toolDefs(role: WorkflowRole): SennitTool[]
  export function allowedToolsFor(role: WorkflowRole): string[]      // `mcp__sennit__<name>`
  export type ToolCall =
    | { tool: 'save_spec'; markdown: string } | { tool: 'save_tasks'; tasks: unknown }
    | { tool: 'finish_task'; summary: string } | { tool: 'report_review'; result: 'clean' | 'issues'; issues: ReviewIssue[] }
  export function parseToolCall(role: WorkflowRole, name: string, args: unknown): { ok: true; call: ToolCall } | { ok: false; error: string }
  export const MAX_SPEC_CHARS = 200_000
  export const MAX_SUMMARY_CHARS = 4_000
  ```
- Schemas (plain JSON Schema, `additionalProperties: false`): `save_spec { markdown: string }`; `save_tasks { tasks: PlannedTask[] }`, whose item properties carry a description each, saying what `now`/`want`/`doneWhen`/`testFirst`/`areas`/`dependsOn` mean, worded from the spec's Tasks table; `finish_task { summary: string }`; `report_review { result: 'clean'|'issues', issues: { file, problem, severity: 'important'|'minor' }[] }`. Descriptions say what the call does and when to make it (Claude finds the tools through ToolSearch, so the description is what it reads).
- `parseToolCall` validates again (never trust the schema). A tool outside the role → `Sennit's <role> session has no tool named <name>.` `markdown`/`summary` must be non-blank and within limits. `result: 'issues'` needs at least one issue. `result: 'clean'` with an `important` issue → `A clean review can't have important issues; report result "issues".` Every issue needs a non-blank `problem`; `file` may be `''` for task-wide issues. `save_tasks`' list itself is checked later by `validatePlan`, which the runner calls.

- [ ] **Step 1: Write the failing tests**

```ts
it('gives each role only its tools', () => {
  expect(toolDefs('planning').map((t) => t.name)).toEqual(['save_tasks'])
  expect(allowedToolsFor('implementer')).toEqual(['mcp__sennit__finish_task'])
  expect(parseToolCall('reviewer', 'finish_task', { summary: 'x' })).toEqual({ ok: false, error: expect.stringMatching(/no tool named finish_task/) })
})
it('validates arguments', () => {
  expect(parseToolCall('requirements', 'save_spec', { markdown: '  ' }).ok).toBe(false)
  expect(parseToolCall('reviewer', 'report_review', { result: 'issues', issues: [] }).ok).toBe(false)
  expect(parseToolCall('reviewer', 'report_review', { result: 'clean', issues: [{ file: 'a', problem: 'p', severity: 'important' }] }).ok).toBe(false)
  expect(parseToolCall('reviewer', 'report_review', { result: 'clean', issues: [] })).toEqual({ ok: true, call: { tool: 'report_review', result: 'clean', issues: [] } })
})
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: Sennit tools for each workflow role"`

---

### Task 9: Role briefs and first messages

**Files:**
- Create: `server/workflow/prompts/requirements.md`, `planning.md`, `implementer.md`, `reviewer.md`
- Create: `server/workflow/messages.ts`
- Create: `THIRD_PARTY_NOTICES.md` (repo root)
- Create: `scripts/copy-prompts.ts`; Modify: `package.json` `build` → `tsc -p tsconfig.server.json && node scripts/copy-prompts.ts && vite build`
- Test: `server/workflow/messages.test.ts`, `scripts/copy-prompts.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `ROLE_OF`, `allowedToolsFor` (Task 8).
- Produces:
  ```ts
  export const PROMPTS_DIR: string                       // path.join(import.meta.dirname, 'prompts')
  export function briefPath(role: WorkflowRole): string  // <PROMPTS_DIR>/<role>.md
  export const DIFF_INLINE_CHARS = 60_000
  export type MessageInput = {
    feature: Feature; startText?: string; spec?: string; task?: Task
    earlier?: Task[]                                     // approved or skipped tasks before this one, with their summaries
    review?: ReviewRecord                                // fixer: the review to answer
    diff?: { command: string; text: string }             // reviewer, and implementer after Request changes
  }
  export function firstMessage(kind: SessionKind, input: MessageInput): string
  // scripts/copy-prompts.ts
  export function copyPrompts(fromDir: string, toDir: string): Promise<string[]>   // copies *.md; main copies server/workflow/prompts → dist/server/workflow/prompts
  ```
- **Briefs.** Adapt each from the superpowers 7.0.2 sources at `C:/Users/Cody/.claude/plugins/cache/anthropic-plugin-directory/superpowers/7.0.2-22f0b463e7a5/skills/`. requirements ← `brainstorming/SKILL.md`. planning ← `writing-plans/SKILL.md`. implementer ← `subagent-driven-development/implementer-prompt.md`, `test-driven-development/SKILL.md`, `verification-before-completion/SKILL.md`. reviewer ← `requesting-code-review/code-reviewer.md`, `subagent-driven-development/task-reviewer-prompt.md`. Strip everything that writes files into the repo, commits specs or plans, dispatches subagents, uses the visual companion or names other skills. Each file's first line is `<!-- adapted from superpowers 7.0.2: <skill names> (MIT; see THIRD_PARTY_NOTICES.md) -->`. Every brief must say:
  - it is a step in Sennit's workflow; Sennit's process overrides any other process, plugin or skill instructions; do not call the Skill tool;
  - its tool by full name (`mcp__sennit__…`), that it may first need loading with ToolSearch, and that an error from the tool means fix and call again;
  - requirements: work out what is being built with the person, one question at a time; no code, no files, no git; save with `save_spec` when you agree, and save again after changes;
  - planning: read the code to plan (read only); tasks small enough for one fresh session each, in run order, with the meaning of every field; never write files;
  - implementer: work test-first; commit on the current branch with clear messages; never push, merge, rebase or switch branches; verify before finishing; end with `finish_task`; if you must ask the person, ask and end your turn;
  - reviewer: check the change against the task's `want` and `doneWhen` and for bugs; do not change files; `important` = must be fixed before this task is done (bugs, missing behaviour, broken tests), `minor` = worth knowing, not blocking.
- **`firstMessage`** (exact headings, so tests and later tooling can rely on them):
  - requirements: `# Feature: <title>` then `## Starting point` with `startText` (or `(none given)`).
  - planning: `# Feature: <title>`, `## Spec`, then the spec.
  - implementer: `# Task <order>: <title>`, sections `## Now`, `## Want`, `## Done when`, `## Test first` (if set), `## Areas` (if any), `## Earlier tasks` (`- <title>: <summary>` per earlier task, if any), `## Spec`. After Request changes it adds `## Requested changes` with the note and `## The change so far` with the diff. It ends with the line `Work in this folder on branch <branch>. When done, call mcp__sennit__finish_task with a short summary.`
  - fixer: as implementer, but no Earlier/Spec; adds `## Review issues to fix` listing every issue as `- [<severity>] <file>: <problem>`, and the line `Fix the important issues; fix minor ones if they are quick. Then commit and call mcp__sennit__finish_task.`
  - reviewer: `# Review task <order>: <title>`, `## Want`, `## Done when`, `## The change` with `Run \`<command>\` to see it.`, then the diff text fenced as ```` ```diff ```` when its length ≤ `DIFF_INLINE_CHARS`; otherwise the line `The diff is too large to include; run the command above.` It ends with `Call mcp__sennit__report_review when done.`
- `THIRD_PARTY_NOTICES.md`: a line saying the briefs in `server/workflow/prompts/` are adapted from superpowers 7.0.2 (https://github.com/obra/superpowers), then its `LICENSE` text verbatim.

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['requirements', 'planning', 'implementer', 'reviewer'] as const)('the %s brief exists, names its tools and its sources', async (role) => {
  const text = await fs.readFile(briefPath(role), 'utf8')
  expect(text).toMatch(/^<!-- adapted from superpowers 7\.0\.2: /)
  for (const tool of allowedToolsFor(role)) expect(text).toContain(tool)
  expect(text).toMatch(/Skill tool/)
})
it('the reviewer gets the diff inline only when it is small', () => {
  const small = firstMessage('reviewer', { feature, task, diff: { command: 'git diff a..b', text: '+x' } })
  expect(small).toContain('```diff\n+x')
  const big = firstMessage('reviewer', { feature, task, diff: { command: 'git diff a..b', text: 'x'.repeat(DIFF_INLINE_CHARS + 1) } })
  expect(big).toContain('The diff is too large to include')
})
it('the fixer gets every issue with its severity', () => { /* contains '- [important] a.ts: off by one' and '- [minor] b.ts: name' */ })
it('the implementer after Request changes gets the note and the change so far', () => { /* '## Requested changes' + note; '## The change so far' */ })
it('copyPrompts copies the markdown briefs', async () => { /* temp dirs → returns 4 names, files equal */ })
it('THIRD_PARTY_NOTICES carries the MIT notice', async () => { expect(await fs.readFile('THIRD_PARTY_NOTICES.md', 'utf8')).toMatch(/Copyright \(c\) 2025 Jesse Vincent/) })
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Write the briefs and implement** `messages.ts` and `copy-prompts.ts`. Read each superpowers source in full before adapting it.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: role briefs adapted from superpowers, and first messages"`

---

### Task 10: The session manager launches workflow sessions

**Files:**
- Modify: `server/sessions/manager.ts` (`SessionManagerDeps`, `create`, `launch`, `onEvent` `decision.open`)
- Modify: `server/store/session-log.ts` only if `SessionMeta` needs it (it derives from `SessionSummary`, so `workflow` comes along)
- Test: `server/sessions/manager.test.ts`

**Interfaces:**
- Consumes: `ToolHost` (connection.ts), `rulesFor` (builtin.ts), `SessionWorkflowTag` (Task 1).
- Produces:
  ```ts
  export type WorkflowLaunch = { briefFile: string; allowedTools: string[]; tools: ToolHost }
  // SessionManagerDeps gains:
  workflowLaunch?(meta: SessionMeta): WorkflowLaunch | undefined
  ```
- `create(req)` with `req.workflow`: does **not** write `settings.defaults`. `meta.title = req.title ?? titleFrom(prompt)`, `meta.workflow = req.workflow`. Without `workflow` → exactly as today (`title` is ignored).
- `launch` for a session whose `meta.workflow` is set, on every start and wake: `deps.workflowLaunch(meta)` → `briefFile`, `allowedTools` into `ClaudeLaunch`, `tools` into the connection deps. The gate becomes `evaluateGate(call, rulesFor(personal, project, meta.workflow.role))`. If `workflowLaunch` is missing or returns undefined → the start fails with `Sennit can't run this workflow session: its feature is gone.` (an ordinary start error). Plain sessions launch exactly as today.
- `decision.open` from a workflow session: the decision given to the inbox and broadcast carries `origin: meta.workflow`.

- [ ] **Step 1: Write the failing tests** (in the existing `setup()` harness; add a `workflowLaunch` option)

```ts
it('launches a workflow session with its brief, allowed tools, tool host and role rules', async () => {
  const host: ToolHost = { tools: () => [{ name: 'save_tasks', description: 'd', inputSchema: { type: 'object' } }], call: async () => ({ ok: true, text: 'ok' }) }
  const t = await setup(['gate-skill.json'], { workflowLaunch: () => ({ briefFile: '/b/planning.md', allowedTools: ['mcp__sennit__save_tasks'], tools: host }) })
  const s = await t.manager.create(t.request({ prompt: 'plan', title: 'CSV · planning', workflow: { featureId: 'f', role: 'planning', kind: 'planning' } }))
  expect(s.title).toBe('CSV · planning')
  const argv = (await t.transcript(0))[0].argv
  expect(argv).toEqual(expect.arrayContaining(['--append-system-prompt-file', '/b/planning.md', '--allowedTools', 'mcp__sennit__save_tasks']))
  // the initialize frame in the transcript carries sdkMcpServers ['sennit'];
  // the control_response to the scenario's Skill hook has hookSpecificOutput.permissionDecision 'deny'
  expect(t.settings.defaults[t.project.id]).toBeUndefined()
})
it('tags tool gate cards from workflow sessions with their origin', async () => { /* gate rule Bash ask; decision.opened decision.origin = workflow tag */ })
it('refuses to start a workflow session with no launch for it', async () => { /* workflowLaunch → undefined → state error, error text as above */ })
```
Add `test/scenarios/gate-skill.json`: `expect user`, then a `hook` step for `tool_name: 'Skill'`, then a result frame.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/sessions/manager.test.ts -t "workflow"` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests** → PASS; `npm test` → all pass.
- [ ] **Step 5: Commit** — `git commit -m "feat: the session manager launches workflow sessions"`

---

### Task 11: The runner

**Files:**
- Create: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: everything above. `step`/`Effect` (Tasks 6–7), `FeatureStore` (3), `GitOps` (4), `parseDiff` (5), `validatePlan`/`editTasks` (2), `parseToolCall`/`toolDefs`/`allowedToolsFor` (8), `briefPath`/`firstMessage` (9), `WorkflowLaunch` (10).
- Produces:
  ```ts
  /** The part of SessionManager the runner uses (tests pass a fake). */
  export type WorkflowSessions = {
    create(req: NewSessionRequest): Promise<SessionSummary>
    send(id: string, text: string, mode: SendMode): string
    interrupt(id: string): Promise<void>
    remove(id: string): Promise<void>
    get(id: string): SessionSummary | undefined
  }
  export type RunnerDeps = {
    home: string
    projects: { get(id: string): ProjectInfo | undefined }
    settings(): Settings
    sessions: WorkflowSessions
    broadcast(e: ServerEvent): void
    git?: GitOps                               // default: `git` from git.ts
    now?(): string
  }
  export class WorkflowRunner {
    static load(deps: RunnerDeps): Promise<WorkflowRunner>      // reads the store and applies `restarted` to each feature
    list(): FeatureView[]
    get(id: string): FeatureView | undefined
    create(projectId: string, title: string, startText?: string): Promise<FeatureView>
    act(featureId: string, action: FeatureAction): Promise<FeatureView>   // throws Error(message) when refused
    observe(e: ServerEvent): void
    launchFor(meta: SessionMeta): WorkflowLaunch | undefined
    spec(featureId: string, version?: number): Promise<{ version: number; markdown: string } | undefined>
    startText(featureId: string): Promise<string>
    diff(featureId: string, taskId: string): Promise<DiffFile[]>
    reviews(featureId: string, taskId: string): Promise<ReviewRecord[]>
    remove(featureId: string, o: { removeWorktree: boolean }): Promise<void>
    shutdown(): Promise<void>
  }
  ```
- **One queue per feature.** Every event, action and tool call runs as one job, in arrival order: `f.queue = f.queue.then(job)`. A job reads `ctx` *inside the job*: `now`, `gates = workflowGatesFor(settings().workflow, projectId)`, and, when `feature.worktree` is set, `head`/`clean` from `worktree.sessionCwd`. It then calls `step`, saves the feature and tasks if the state changed, broadcasts `feature.updated`, and runs the effects **without awaiting them inside the queue**. Effects report back by enqueueing new events.
- **Effects:**
  - `start_session` → `sessions.create({ projectId, cwd, model/effort/permissionMode from settings().defaults[projectId] ?? { model: 'default', permissionMode: 'default' }, title: '<feature title> · <kind>' or '<feature title> · task <order> · <kind>', workflow: { featureId, taskId, role: ROLE_OF[kind], kind }, prompt: firstMessage(kind, …) })`. `cwd` is `project.path` for requirements/planning and `worktree.sessionCwd` for task kinds. The message inputs come from the store: spec, start text, earlier tasks, the latest review (fixer), and the diff `startCommit..HEAD` (reviewer, and implementer when `pass > 1`). Success → event `session_started`; a throw → `session_failed` with the message.
  - `send` → `sessions.send(id, text, 'next')`; a throw → `session_failed { sessionId }`. `interrupt` → `sessions.interrupt(id)`, errors ignored.
  - `prepare` → reuse `feature.worktree` if set; else `createWorktree` at `worktreeDir(home, projectId, slug)` on `sennit/<slug>` (project needs `gitRoot`), then `copyIncludes(gitRoot, worktree.path)`. Then `worktree_ready { worktree, setupCommand: setupCommandFor(...) }`. Any throw → `prepare_failed { error: message }`.
  - `run_setup` → `git.runSetup(cmd, worktree.sessionCwd)`; keep the handle so `shutdown`/`remove` can cancel it. On finish → `setup_finished`.
  - `write_review` → `store.writeReview`.
- **Tool calls.** `launchFor(meta)` returns undefined unless `meta.workflow` names a known feature. The `ToolHost` it returns serves `toolDefs(role)`. `call(name, args)` first runs `parseToolCall` (an error goes straight back). Then it enqueues a job and resolves with the step's `reply`:
  - `save_spec` → `version = await store.saveSpec(feature, markdown)` then event `spec_saved`. Only when the session is the live requirements session in phase `requirements`; otherwise skip the write and let the machine produce its error.
  - `save_tasks` → `validatePlan(tasks)`. Errors → reply `{ ok: false, error: 'Sennit could not save these tasks:\n- ' + errors.join('\n- ') }`. Else event `tasks_saved`.
  - `finish_task` / `report_review` → the matching events.
  - A job that throws replies `{ ok: false, error: 'Sennit could not handle this call: <message>' }`.
- **`observe(e)`** (ignored once shutting down) maps session events to features by the session's `workflow.featureId`, using `sessions.get(id)?.workflow`:
  - `session.event` with `turn.done` → `turn_ended`.
  - `session.updated` with `state === 'error'` → `session_failed { sessionId, error: session.error }`.
- **`create`**: the project must exist and have a `gitRoot` (`Features need a git project.`), and the title must be non-blank. The slug is `slugify(title)`, made unique among this project's features with `-2`, `-3`, …. It saves the feature (phase `requirements`) and the start text, then creates the requirements session in `project.path` with the requirements first message. The session id is recorded as `requirementsSessionId`, and `live` is the requirements session.
- **`act`**: `set_tasks` runs in a job. It is refused unless the phase is `plan_review`, `preparing` or `running` (`Wait for the planner to finish.` in planning). It calls `editTasks`; errors are joined into the thrown message. It sets `tasksEdited = true`. Every other action → event `action`; a step `error` is thrown. `act` resolves with the view after the job.
- **`remove`**: first, if `removeWorktree` and `feature.worktree` → `git.removeWorktree` (a throw aborts, nothing else removed). Then cancel any setup, `sessions.remove` every session of the feature (ignore unknown), `store.remove`, drop it from memory, broadcast `feature.removed`. The branch is kept.
- **`shutdown`**: set closing (no new jobs; `observe` ignores), cancel setups, await the queues.
- **`diff`**: `startCommit..(endCommit ?? HEAD)` in the worktree → `parseDiff`. A task not started yet → `[]`.

- [ ] **Step 1: Write the failing tests.** Use a fake `WorkflowSessions` that records creates/sends/interrupts and hands out ids `s1, s2, …`; a real temp git repo as the project (`git init -q -b main`, one commit); `projects.get` returning it with `gitRoot`; real `FeatureStore` on a temp home. The test plays Claude by calling `runner.launchFor(metaOf(sessionId)).tools.call(...)` and committing in `feature.worktree.sessionCwd` itself.

```ts
it('runs a feature from requirements to done', async () => {
  settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human' }
  const f = await runner.create(project.id, 'CSV export', 'Export rows as CSV')
  expect(fake.created[0]).toMatchObject({ cwd: project.path, workflow: { role: 'requirements' }, prompt: expect.stringContaining('Export rows as CSV') })
  expect(await tool('s1', 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
  await runner.act(f.id, { type: 'plan_it' })
  expect(await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
  await runner.act(f.id, { type: 'start' })
  const wt = await waitFor(() => runner.get(f.id)!.worktree)
  expect(wt.branch).toBe('sennit/csv-export')
  await commitIn(wt.sessionCwd, 'a.txt')
  expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
  expect(await tool('s4', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
  expect(runner.get(f.id)!.tasks[0].status).toBe('your_review')
  expect(featureAttention(runner.get(f.id)!)).toEqual({ kind: 'task_review', taskId: 't1' })
  expect((await runner.diff(f.id, 't1')).map((d) => d.path)).toEqual(['a.txt'])
  await runner.act(f.id, { type: 'approve', taskId: 't1' })
  // ...task 2 the same...
  expect(runner.get(f.id)!.phase).toBe('done')
  expect(await currentBranch(project.path)).toBe('main')
})
it('reads turn.done during the finish_task check as part of the same step (Review Focus 4)', async () => {
  // slow GitOps.isClean (resolves after 200 ms); call finish_task, then immediately observe a turn.done for that session
  // → task goes to agent_review, never needs_you
})
it('rejects bad tasks back to the planner with every error', async () => { /* save_tasks [] → ok:false, error contains 'Give at least one task.' */ })
it('a session that fails to start needs you; retry starts a fresh one', async () => { /* fake.create throws once → task needs_you session_failed; act retry → new create */ })
it('an existing branch stops preparing with needs you (Review Focus 3)', async () => {
  // git branch sennit/csv-export in the project first → after start: blocked.reason setup_failed, detail mentions the branch; no worktree folder made
})
it('comes back paused after a restart and resumes the same session (Review Focus 2)', async () => {
  // run to implementer s3 live; shutdown; WorkflowRunner.load with same home → paused message s3; act resume → fake.sent includes [s3, RESUME_TEXT]
})
it('runs the setup command and copies included files', async () => { /* setupCommand 'node -e "require(\'fs\').writeFileSync(\'setup.txt\',\'1\')"' → file exists in sessionCwd, setup.status ok */ })
it('set_tasks edits waiting tasks and marks them edited', async () => { /* in plan_review */ })
it('remove deletes the store folder and the worktree, keeps the branch', async () => { /* removeWorktree true → folder gone; git branch --list sennit/csv-export still lists it; feature.removed broadcast */ })
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/workflow/runner.test.ts` → FAIL.
- [ ] **Step 3: Implement** `WorkflowRunner`.
- [ ] **Step 4: Run the tests** → PASS; `npm test` → all pass.
- [ ] **Step 5: Commit** — `git commit -m "feat: the workflow runner"`

---

### Task 12: Wire the runner into the app and the API

**Files:**
- Modify: `server/app.ts` (create the runner after the manager; `workflowLaunch` and `broadcast` taps; shut it down before the manager; snapshot `features`)
- Modify: `server/http/routes.ts` (`App.workflow`, new routes, project delete)
- Create: `server/workflow/actions.ts` (`parseFeatureAction`)
- Test: `server/http/routes.test.ts`, `server/workflow/actions.test.ts`, `server/app.test.ts`

**Interfaces:**
- Consumes: `WorkflowRunner` (Task 11).
- Produces:
  - `App` gains `workflow: WorkflowRunner`.
  - `export function parseFeatureAction(body: unknown): FeatureAction`. It throws `Error` with a 400-ready message. It checks `type` against the union, `taskId`/`note` as text and `tasks` as an array (the runner validates the contents).
  - Routes (unknown feature → 404 `Unknown feature: <id>`):
    - `POST /api/projects/:id/features` `{ title, start? }` → `FeatureView`
    - `POST /api/features/:id/act` `FeatureAction` → `FeatureView`
    - `GET /api/features/:id/spec` (`?version=n` optional) → `{ version, markdown }`, or 404 `No spec yet.`
    - `GET /api/features/:id/start` → `{ text }`
    - `GET /api/features/:id/tasks/:taskId/diff` → `DiffFile[]`
    - `GET /api/features/:id/tasks/:taskId/reviews` → `ReviewRecord[]`
    - `POST /api/features/:id/delete` `{ removeWorktree: boolean }` → `{}`
  - `POST /api/projects/:id/delete` refuses with 400 `Delete this project's features first.` while the project has features. It also drops `settings.workflow.projects[id]`.
  - The snapshot carries `features: workflow.list()`.
- In `app.ts`: `let runner: WorkflowRunner | undefined`. The manager gets `workflowLaunch: (meta) => runner?.launchFor(meta)` and `broadcast: (e) => { hub.broadcast(e); runner?.observe(e) }`. Load order: `manager.load()`, then `runner = await WorkflowRunner.load(...)` (sessions must be known before features are restored). `shutdown`: `runner.shutdown()` → `manager.shutdown()` → `server.close()`.

- [ ] **Step 1: Write the failing tests**

```ts
// actions.test.ts
it('parses actions and refuses unknown ones', () => {
  expect(parseFeatureAction({ type: 'approve', taskId: 't1' })).toEqual({ type: 'approve', taskId: 't1' })
  expect(() => parseFeatureAction({ type: 'merge' })).toThrow(/type must be one of/)
  expect(() => parseFeatureAction({ type: 'request_changes', taskId: 't1' })).toThrow(/note/)
})
// routes.test.ts (the harness's App gets a stub `workflow`)
it('routes feature calls and 404s unknown features', async () => { /* POST act on unknown → 404; on known → calls workflow.act with the parsed action */ })
it('will not delete a project that has features', async () => { /* 400 'Delete this project's features first.' */ })
// app.test.ts
it('puts features in the snapshot', async () => { /* createSennit → GET /api/events first frame snapshot.features === [] */ })
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests** → PASS; `npm test` and `npm run typecheck` → clean.
- [ ] **Step 5: Commit** — `git commit -m "feat: feature API and runner wiring"`

---

### Task 13: End to end with the fake Claude

**Files:**
- Modify: `test/fake-claude/fake-claude.mjs` (new step `sh`; header comment)
- Create: `test/scenarios/wf-requirements.json`, `wf-planning.json`, `wf-implementer.json`
- Create: `test/e2e-workflow.test.ts`
- Test: `test/fake-claude/fake-claude.test.ts` (the `sh` step)

**Interfaces:**
- Consumes: `createSennit` (Task 12), the `mcp` step from plan 1.
- Produces: fake step `{ sh: string }`. It runs `execSync(sh, { cwd: process.cwd(), stdio: 'ignore', shell: true })` and records `{ sh, ok }` in the transcript. A failure records `ok: false` and carries on.

- [ ] **Step 1: Write the failing tests**
  - `fake-claude.test.ts`: an `sh` step that writes a file is seen in the session's cwd.
  - Scenarios. Each is `expect user` → `mcp tools/call` with the role's tool and arguments → a `result` frame. The implementer's comes first: `sh` `git add -A && git -c user.name=t -c user.email=t@example.invalid commit -qm "add a" --allow-empty-message` after writing `a.txt` with `node -e`.
  - `e2e-workflow.test.ts`: a temp git repo as the project; `settings.workflow.gates = { planReview: 'auto', taskReview: 'human' }` set through `POST /api/settings`; `claudeCommand` hands out the three scenarios in order. Over HTTP: create the feature → wait until the spec is saved (`GET …/spec` 200) → `act plan_it` → wait for phase `running` and task `t1` `your_review` (the SSE `feature.updated` frames) → `GET …/diff` lists `a.txt` → `act approve` → phase `done`. Then `git branch --list sennit/*` in the project lists the branch, and the project folder's branch is unchanged.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run test/e2e-workflow.test.ts test/fake-claude/fake-claude.test.ts` → FAIL.
- [ ] **Step 3: Implement** the `sh` step and the scenarios. Fix whatever the end-to-end run turns up in the code under test, not in the test.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` → all pass.
- [ ] **Step 5: Commit** — `git commit -m "test: a feature end to end with the fake Claude"`

---

## After this plan

Plan 3 (UI) builds on `FeatureView`, `featureAttention`, the feature routes and the `feature.updated`/`feature.removed` events: the sidebar row, the split view with the task panel, task editing, the diff view, inbox cards for plan review / task review / needs you, Settings for the workflow gates and the setup command, and the browser screenshot check at 1920 and 1366.
