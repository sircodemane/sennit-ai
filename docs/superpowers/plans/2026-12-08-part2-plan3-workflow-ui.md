# Part 2 plan 3: the workflow UI — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person can run a feature from the browser: start it under a project, see it as one sidebar row, work in a split view (chat left, task panel right), edit the plan and Start, review each task's diff and the agent's review, answer feature cards in the inbox, set workflow gates in Settings, and delete a feature.

**Architecture:** The store learns features (`snapshot.features`, `feature.updated`, `feature.removed`) and a feature selection: `selectedFeatureId` plus a `featurePane` saying what the left side shows. `selectedSessionId` stays the session the chat shows, so `Conversation`, `Composer`, `TurnFooter` and `watchViewed` work unchanged inside the feature view. Pure helpers in `web/src/featureLabels.ts` turn a `FeatureView` into words; `web/src/featureActions.ts` holds selection, following the live session, and posting actions. New components under `web/src/components/feature/`. One small server change (Task 1).

**Tech Stack:** React 19, zustand 5, CSS modules on the tokens in `web/src/styles/tokens.css`, vitest + Testing Library in jsdom, headless Edge for the layout check. No new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md` (section "UI", plus "Features" and "Gates"). Builds on plan 2 (`docs/superpowers/plans/2026-12-08-part2-plan2-workflow-engine.md`): types in `shared/workflow.ts` (`FeatureView`, `Task`, `FeatureAction`, `TaskEdit`, `featureAttention`, `DiffFile`, `ReviewRecord`), routes in `server/http/routes.ts`. Mockup the user agreed to: `.superpowers/brainstorm/5019-1796747735/content/feature-split.html`.

## Global Constraints

- Imports use `.ts` / `.tsx` extensions, like the rest of the repo. Never `.js`.
- Single-file vitest runs start from `D:/projects/sennit` (upper-case `D:`): `cd D:/projects/sennit && npx vitest run <file>`.
- Never run `npm run build` and never write into `dist/` or `~/.sennit`: the user runs Sennit from them. Never start or stop the user's Sennit on port 7373.
- No new dependencies. Colours, spacing and radii come from `tokens.css` variables; no raw hex in component CSS (diff colours get new tokens in Task 8).
- Only the server moves status. The UI posts `FeatureAction`s to `POST /api/features/:id/act` and shows the server's error text verbatim when one comes back.
- Plain-chat behaviour is unchanged: sessions without `summary.workflow` list, select and render exactly as today.
- The feature's own sessions (`summary.workflow` set) never appear in the sidebar.
- Copy is plain and short, in the voice of the existing UI ("Needs you", "Nothing needs you right now."). Exact strings this plan fixes are quoted; everything else is the implementer's choice in that voice.
- Stages shown: Requirements, Planning, Running, then Testing and Finalize greyed out with the title "Coming later".
- Narrow layout: the task panel folds into a **Tasks** button when the middle column is narrower than **1040px** (a container query on the feature view; 1920 → middle 1340 is wide, 1366 → middle 786 is narrow).

## Review Focus

1. **The selected feature disappears** (deleted here or in another tab, or gone from a reconnect snapshot): the middle falls back to the empty "Pick a session" state with no crash, and a worktree-removal error from the delete stays visible as a notice. Tests in Tasks 2 and 9.
2. **A workflow session reached from outside the feature view** (an inbox tool-gate card's session link, a desktop notification): it opens that session's feature with that chat on the left, not a bare chat with no panel. Test in Task 2.
3. **A `feature.updated` arrives while the person is editing tasks** (the run moves on, another tab saves): the open draft is kept, not reset under their cursor; Save's server error is shown verbatim. Test in Task 7.
4. **A task with no diff yet, an empty diff, or a failed diff fetch:** no diff link before `startCommit`; "No changes" for `[]`; the error with Try again on failure. Tests in Tasks 6 and 8.
5. **The live session changes while the feature is open** (planner → reviewer → next implementer, or a task reaches your review): the chat follows when the pane is "live", jumps to the task's Diff when it reaches your review, and never moves when the person picked a specific session. Test in Task 2.

## Where this plan departs from the spec (small, on purpose)

- **Delete reports a worktree it couldn't remove in the reply, not as an error.** `POST /api/features/:id/delete` returns `{ worktreeError?: string }` with 200 once the feature is gone, so the UI can tell "deleted, but remove this folder yourself" from "not deleted". Task 1.
- **The "Plan" link renders the task list as markdown** (title, now, want, done when, test first, areas, depends on), since the plan is data, not a file.
- **No desktop notifications for feature cards** in this plan. They count in the tab title and the inbox badge.

---

## File structure

| File | Responsibility |
|---|---|
| `server/workflow/runner.ts` (modify) | `remove` waits for review writes; reports worktree errors instead of throwing |
| `server/http/routes.ts` (modify) | delete route returns the runner's result |
| `web/src/store.ts` (modify) | `features`, `selectedFeatureId`, `featurePane`, `panelOpen`, `featureNotice`; feature events |
| `web/src/featureActions.ts` (new) | `showFeature`, `chatSessionFor`, `followedSession`, `watchFeatureLive`, `postFeatureAction`, `useFeatureAct` |
| `web/src/sessionActions.ts` (modify) | `selectSession` routes workflow sessions into their feature |
| `web/src/featureLabels.ts` (new) | every word the UI says about a feature: lines, labels, headings, plan markdown |
| `web/src/attention.ts` (modify) | tab title counts feature cards |
| `web/src/components/feature/FeatureRow.tsx` (new) | the sidebar row |
| `web/src/components/feature/NewFeatureForm.tsx` (new) | title + starting text |
| `web/src/components/feature/FeatureScreen.tsx` + `.module.css` (new) | the split view, the narrow fold |
| `web/src/components/feature/FeatureLeft.tsx` (new) | left pane switch: chat, spec, plan, task review tabs |
| `web/src/components/feature/TaskPanel.tsx` + `.module.css` (new) | right panel: title, stages, links, feature actions, task rows |
| `web/src/components/feature/TaskRow.tsx` (new) | one task: status, session links, task actions |
| `web/src/components/feature/TaskEditor.tsx` (new) | editable task list, Save, Start |
| `web/src/components/feature/DiffView.tsx` + `.module.css` (new) | read-only unified diff |
| `web/src/components/feature/ReviewList.tsx` (new) | the agent review rounds |
| `web/src/components/feature/DeleteFeature.tsx` (new) | delete confirm |
| `web/src/components/feature/FeatureCard.tsx` (new) | inbox card |
| `web/src/components/WorkflowSettings.tsx` (new) | Settings section |
| `App.tsx`, `ProjectGroup.tsx`, `Conversation.tsx`, `Inbox.tsx`, `DecisionCard.tsx`, `SettingsPage.tsx` (modify) | wiring |

Test files sit next to their source, as today (`*.test.ts(x)`, `// @vitest-environment jsdom` for components). Test fixtures: add `web/src/test/features.ts` with `featureView(overrides?: Partial<FeatureView>): FeatureView` and `task(overrides?: Partial<Task>): Task` builders (Task 2), and use them everywhere after.

---

### Task 1: Delete waits for review writes and reports a worktree it couldn't remove

**Files:**
- Modify: `server/workflow/runner.ts` (`remove`, around line 208)
- Modify: `server/http/routes.ts` (`POST /api/features/:id/delete`)
- Test: `server/workflow/runner.test.ts`, `server/http/routes.test.ts`

**Interfaces:**
- Produces: `WorkflowRunner.remove(featureId: string, o: { removeWorktree: boolean }): Promise<{ worktreeError?: string }>`; the route replies `200 { worktreeError?: string }`.

- [ ] **Step 1: Write the failing tests** in `runner.test.ts`:
  - `it('waits for a pending review write before deleting the feature folder')`: make the store's `writeReview` return a promise you resolve by hand; drive a reviewer's `report_review` so a `write_review` effect starts; call `remove(id, { removeWorktree: false })`; resolve the write after `remove` was called; await `remove`; assert the feature folder does not exist (no `reviews/` recreated).
  - `it('deletes the feature and reports a worktree it could not remove')`: a fake git whose `removeWorktree` rejects with `new Error("'<path>' contains modified or untracked files, use --force to delete it")`; `await remove(id, { removeWorktree: true })` resolves to `{ worktreeError }` where `worktreeError` contains the worktree path and the git text, and also says the branch `sennit/<slug>` is kept; `list()` no longer has the feature; a `feature.removed` was broadcast.
  - Update any existing test that expected `remove` to throw after deleting.
  - In `routes.test.ts`, the delete case expects `{ status: 200, body: {} }` on success, and `body: { worktreeError: '…' }` when the runner reports one.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run server/workflow/runner.test.ts server/http/routes.test.ts` → the new cases FAIL.
- [ ] **Step 3: Implement.** In `remove`, after the second `drain`, `await e.reviewWrites` before the store folder goes. Replace the final `throw` with a return of `{ worktreeError: \`Sennit deleted the feature but couldn't remove its worktree at ${wt.path}. Delete that folder yourself once you've kept what you need; the branch ${wt.branch} is kept. (${errorText(err)})\` }`. Errors before anything is deleted (unknown project, already removing) still throw. The route returns the result.
- [ ] **Step 4:** Same command → PASS. Then `npx vitest run server test` → PASS.
- [ ] **Step 5: Commit** `fix: wait for review writes on delete and report a worktree left behind`

---

### Task 2: Features in the store, feature selection, following the live session

**Files:**
- Modify: `web/src/store.ts`, `web/src/sessionActions.ts`
- Create: `web/src/featureActions.ts`, `web/src/test/features.ts`
- Test: `web/src/store.test.ts`, `web/src/featureActions.test.ts`

**Interfaces:**
- Produces (store):
  ```ts
  export type ReviewTab = 'diff' | 'implementer' | 'review'
  export type FeaturePane =
    | { kind: 'live' }                                   // follow the feature's live session
    | { kind: 'session'; sessionId: string }             // a session the person picked
    | { kind: 'spec' } | { kind: 'plan' }
    | { kind: 'task'; taskId: string; tab: ReviewTab }   // the review tabs for one task
  // State gains:
  features: Record<string, FeatureView>
  selectedFeatureId: string | null
  featurePane: FeaturePane          // initial { kind: 'live' }
  panelOpen: boolean                // the narrow-screen overlay; initial false
  featureNotice: string | null      // shown over the middle column until dismissed
  ```
  `applyServerEvent`: `snapshot` fills `features` from `snapshot.features` and keeps `selectedFeatureId` only if it is still there (else `null` and `featurePane: { kind: 'live' }`); `feature.updated` replaces one; `feature.removed` drops it and, if it was selected, clears `selectedFeatureId`, `selectedSessionId` and resets the pane.
- Produces (`featureActions.ts`):
  - `followedSession(f: FeatureView): string | undefined` — `f.live?.sessionId`, else the last entry of the last task (by `order`) that has `sessions`, else the last `planningSessionIds`, else `requirementsSessionId`.
  - `chatSessionFor(f: FeatureView, pane: FeaturePane): string | undefined` — `live` → `followedSession(f)`; `session` → its id; `task` with tab `implementer` → that task's last session whose kind is `implementer` or `fixer`; otherwise `undefined`.
  - `showFeature(featureId: string, pane?: FeaturePane): void` — sets `view: 'main'`, `selectedFeatureId`, `featurePane` (default `{ kind: 'live' }`), `selectedSessionId: chatSessionFor(...) ?? null`; when that id is set, `loadEvents(id)` and posts `/viewed` (reuse what `selectSession` does).
  - `watchFeatureLive(): () => void` — a store subscription. While a feature is selected: if the pane is `live` and `chatSessionFor` changed, update `selectedSessionId` (load + viewed); if `featureAttention` turns into `task_review` for a task that wasn't in review before and the pane is `live`, switch to `{ kind: 'task', taskId, tab: 'diff' }`. A `session`, `spec`, `plan` or `task` pane never moves on its own.
  - `postFeatureAction(featureId: string, action: FeatureAction): Promise<FeatureView>` — posts, then applies the returned view as a `feature.updated` (so the panel updates before the SSE echo).
  - `useFeatureAct(featureId: string): { act: (a: FeatureAction) => Promise<boolean>; busy: boolean; error: string | null; clearError: () => void }` — one action at a time; `act` resolves `true` on success, `false` with `error` set to the server text.
- Modifies `selectSession(id)`: if `sessions[id]?.workflow` is set, call `showFeature(workflow.featureId, { kind: 'session', sessionId: id })` instead; otherwise as today plus `selectedFeatureId: null`.
- Mount `watchFeatureLive` in `useAttention()` next to `watchViewed`.

- [ ] **Step 1: Write the failing tests.**
  - `store.test.ts`: `it('loads features from the snapshot and keeps a selected feature that still exists')`; `it('drops the selection when the snapshot no longer has the feature')`; `it('replaces a feature on feature.updated')`; `it('clears the selection and chat when the selected feature is removed')`.
  - `featureActions.test.ts`:
    - `followedSession`: live wins; then the latest task session; then the latest planner; then requirements.
    - `chatSessionFor` for each pane kind; `implementer` tab picks the last fixer over an earlier implementer.
    - `it('opens a workflow session inside its feature')`: a session with `workflow: { featureId: 'f1', role: 'implementer', kind: 'implementer', taskId: 't1' }`; `selectSession(id)` → `selectedFeatureId === 'f1'`, pane `{ kind: 'session', sessionId: id }`, `selectedSessionId === id`.
    - `it('selecting a plain session leaves the feature view')`.
    - `it('follows the live session while the pane is live')`: select `f1` live on session `a`; `feature.updated` with `live.sessionId: 'b'` → `selectedSessionId === 'b'`.
    - `it('does not move a session the person picked')`: same update with pane `session` → unchanged.
    - `it('opens the diff when a task reaches your review')`: live pane, task `t2` goes to `your_review` → pane `{ kind: 'task', taskId: 't2', tab: 'diff' }`.
    - `useFeatureAct`: success returns `true` and applies the view; a 400 `ApiError('Save a spec first.')` returns `false` with that error.
  Mock `api.get`/`api.post` with `vi.spyOn`, as `sessionActions.test.ts` does.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/store.test.ts web/src/featureActions.test.ts` → FAIL.
- [ ] **Step 3: Implement** the store fields and events, `featureActions.ts`, the `selectSession` change, the fixtures file, and the mount.
- [ ] **Step 4:** Same command → PASS; then `npx vitest run web` → PASS (existing session tests unchanged).
- [ ] **Step 5: Commit** `feat(web): keep features in the store and select a feature with its live chat`

---

### Task 3: The words: feature labels

**Files:**
- Create: `web/src/featureLabels.ts`
- Test: `web/src/featureLabels.test.ts`

**Interfaces** (all pure; later tasks use only these for text):
- `TASK_STATUS_LABEL: Record<TaskStatus, string>` — `waiting`, `implementing`, `agent review`, `fixing`, `your review`, `approved`, `skipped`, `needs you`.
- `REASON_LABEL: Record<NeedsYouReason, string>` — `review limit reached`, `nothing committed`, `session failed`, `stopped without finishing`, `setup failed`.
- `TASK_REVIEW_LABEL: Record<TaskReviewGate, string>` — `off`: `No review`, `agent`: `Agent only`, `human`: `You only`, `agent_then_human`: `Agent, then you`. `PLAN_REVIEW_LABEL: Record<PlanReviewGate, string>` — `ask`: `Ask me`, `auto`: `Go straight on`.
- `currentTask(f: FeatureView): Task | undefined` — the first task by `order` whose status is not `approved` or `skipped`.
- `featureLine(f: FeatureView): string` — the sidebar's second line:
  - `blocked` → `needs you: <reason>`; `requirements` → `requirements`; `planning` → `planning`; `plan_review` → `plan review`; `preparing` → `running setup` when `setup.status === 'running'`, else `preparing worktree`; `running` → `task <i>/<n> · <status label>` for `currentTask` (i = its position in order); `done` → `all <n> tasks approved` (`all tasks done` when some were skipped).
  - Paused adds the prefix `paused · `.
- `featureDot(f: FeatureView, sessions: Record<string, SessionSummary>): SessionState` — `needs_you` when `featureAttention(f)` is set; `idle` when paused or `done`; else the live session's state when it is `working` or `starting`; else `idle`.
- `stageIndex(phase: FeaturePhase): 0 | 1 | 2` — requirements 0; planning and plan_review 1; preparing, running, done 2. `STAGES = ['Requirements', 'Planning', 'Running', 'Testing', 'Finalize']`.
- `reviewLine(t: Task): string | undefined` — from `t.reviews` in the current pass (`r.pass === t.pass`): none → undefined; last clean with k earlier issue rounds → `Agent review: clean` / `Agent review: clean after 1 fix` / `… after k fixes`; last with issues → `Agent review: <important> important, <minor> minor`. Append ` (<m> minor noted)` to a clean line when the clean round recorded minor issues.
- `sessionLinkLabel(s: TaskSession): string` — `implementer`, `fixer <round>`, `review <round>`; prefix `pass <pass> · ` when `pass > 1`.
- `sessionHeading(f: FeatureView, tag: SessionWorkflowTag | undefined, live: boolean): string` — `Requirements chat`, `Planning`, or `Task <i> · <title> · <kind>`; ` (live)` appended when `live`.
- `originLine(origin: SessionWorkflowTag, f: FeatureView | undefined): string` — `<feature title> · task <i> · <kind>` (no task part for requirements/planning; `A deleted feature` when `f` is undefined).
- `planMarkdown(tasks: Task[]): string` — `## <i>. <title>` then labelled lines **Now**, **Want**, **Done when**, **Test first** (if any), **Areas** (if any, comma-joined, in backticks), **Depends on** (if any, as task numbers).

- [ ] **Step 1: Write the failing tests**, one `it` per function above with the exact strings listed, including: a paused running feature → `paused · task 2/4 · agent review`; blocked beats paused; `done` with a skipped task; `reviewLine` for 0, 1 and 2 fixes and for a clean round with 2 minor issues → `Agent review: clean after 1 fix (2 minor noted)`; reviews from an earlier pass are ignored.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/featureLabels.test.ts` → FAIL.
- [ ] **Step 3: Implement** `featureLabels.ts`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5: Commit** `feat(web): add the words the UI uses for features and tasks`

---

### Task 4: Sidebar: the feature row, hidden workflow sessions, New feature

**Files:**
- Create: `web/src/components/feature/FeatureRow.tsx`, `web/src/components/feature/NewFeatureForm.tsx`
- Modify: `web/src/components/ProjectGroup.tsx`, `web/src/components/StreamList.tsx`
- Test: `web/src/components/feature/FeatureRow.test.tsx`, `web/src/components/feature/NewFeatureForm.test.tsx`, `web/src/components/StreamList.test.tsx`

**Interfaces:**
- Consumes: `featureLine`, `featureDot` (Task 3); `showFeature` (Task 2).
- Produces: `FeatureRow({ feature }: { feature: FeatureView })`; `NewFeatureForm({ project, onDone }: { project: ProjectInfo; onDone: () => void })`. `ProjectGroup` gains a `features: FeatureView[]` prop.

Behaviour: features list above plain sessions in the project group, newest `updatedAt` first, styled like a session row (reuse `SessionRow.module.css` classes), selected when `selectedFeatureId` matches. Click → `showFeature(id)`. No ⋯ menu (delete lives in the panel). `StreamList` passes only sessions without `workflow`, and the project's features. Under **+ New session** add **+ New feature**: a form with **Title** (required) and **What do you want?** (textarea, optional, placeholder `Describe it, or paste a ticket`), buttons **Start** and **Cancel**. Start posts `POST /api/projects/:id/features { title, start? }` (omit `start` when blank), applies the returned view as `feature.updated`, calls `showFeature(view.id)` and `onDone()`. Errors show in the form with `role="alert"`; the form stays filled.

- [ ] **Step 1: Write the failing tests:**
  - `StreamList.test.tsx`: `it('hides the sessions a feature runs')` — a session with `workflow` set is not listed; a plain one is. `it('lists a feature under its project with its line')` — `Export CSV` and `task 2/4 · agent review` appear.
  - `FeatureRow.test.tsx`: clicking selects the feature (`selectedFeatureId`); the dot's accessible name is `needs you` for a feature in `plan_review`.
  - `NewFeatureForm.test.tsx`: Start is disabled with an empty title; it posts `{ title: 'Export CSV', start: 'From JIRA-12' }` and selects the returned feature; a blank start text is omitted; a server error is shown and the fields keep their text.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/StreamList.test.tsx web/src/components/feature` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(web): list features in the sidebar and start one from a project`

---

### Task 5: The feature view: split layout, the left pane, the narrow fold

**Files:**
- Create: `web/src/components/feature/FeatureScreen.tsx`, `FeatureScreen.module.css`, `FeatureLeft.tsx`
- Modify: `web/src/components/App.tsx`, `web/src/components/App.module.css`, `web/src/components/Conversation.tsx`
- Test: `web/src/components/feature/FeatureScreen.test.tsx`, `web/src/components/App.test.tsx`

**Interfaces:**
- Consumes: store fields and `showFeature` (Task 2); `sessionHeading`, `planMarkdown` (Task 3).
- Produces:
  - `Conversation({ children, heading }: { children?: ReactNode; heading?: string })` — `heading` replaces the session title in the header when given. Nothing else changes.
  - `FeatureScreen()` — reads the selected feature. Layout: `<section aria-label="Feature">` with the left pane and `<TaskPanel>` (a placeholder `<aside aria-label="Tasks">` with the title until Task 6 fills it). A **Tasks** button (`aria-expanded={panelOpen}`) toggles `panelOpen`; CSS hides it when wide.
  - `FeatureLeft({ feature }: { feature: FeatureView })` — by `featurePane.kind`:
    - `live` / `session`: `<Conversation heading={sessionHeading(...)}><Composer /></Conversation>`; when `chatSessionFor` is undefined (the requirements session is still starting), a status line `Starting…`.
    - `spec`: fetches `GET /api/features/:id/spec`, renders `<Markdown>` under a heading `Spec (version <n>)`; 404 → `No spec yet.`; other errors → message + **Try again**. Refetch when `specVersion` changes.
    - `plan`: `<Markdown text={planMarkdown(tasks)} />` under `Plan`.
    - `task`: placeholder for Task 8's tabs.
  - `App`: a `.middle` wrapper (flex column, `min-width: 0`) holds the notice strip (Task 9 fills it) and either `<FeatureScreen />` when `selectedFeatureId` is set or the existing `<Conversation><Composer/></Conversation>`.

CSS: `.feature { container-type: inline-size; display: grid; grid-template-columns: minmax(0, 1fr) 380px; }` with the left column's chat still capped by `--column-max`. `@container (max-width: 1039px)`: one column; the panel becomes an absolutely positioned overlay on the right edge (`width: min(380px, 100%)`, raised, `var(--surface)` background, shadow), shown only when `[data-open='true']`; the **Tasks** button shows. Panel scrolls on its own (`overflow-y: auto`, full height).

- [ ] **Step 1: Write the failing tests:**
  - `App.test.tsx`: `it('shows the feature view when a feature is selected')` — `region "Feature"` present, `main "Conversation"` inside it.
  - `FeatureScreen.test.tsx`: the chat header shows `Task 2 · Export endpoint · implementer (live)` for a live implementer; the **Tasks** button toggles `data-open` on the panel and its `aria-expanded`; the spec pane renders the fetched markdown and `Spec (version 2)`; a 404 shows `No spec yet.`; the plan pane shows `## 1. CSV writer`'s rendered heading.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/App.test.tsx web/src/components/feature/FeatureScreen.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS; `npx vitest run web` → PASS.
- [ ] **Step 5: Commit** `feat(web): add the feature view with the chat on the left`

---

### Task 6: The task panel: stages, links, feature actions, task rows

**Files:**
- Create: `web/src/components/feature/TaskPanel.tsx`, `TaskPanel.module.css`, `TaskRow.tsx`
- Modify: `web/src/components/feature/FeatureScreen.tsx` (use `TaskPanel`)
- Test: `web/src/components/feature/TaskPanel.test.tsx`, `TaskRow.test.tsx`

**Interfaces:**
- Consumes: `useFeatureAct`, `showFeature` (Task 2); every label from Task 3.
- Produces: `TaskPanel({ feature }: { feature: FeatureView })`, `TaskRow({ feature, task, index }: { feature: FeatureView; task: Task; index: number })`. Task 7 replaces the task list with `TaskEditor` when editing; Task 9 adds `DeleteFeature` at the bottom.

Panel, top to bottom:
1. The feature title (`h2`).
2. Stages: the five `STAGES`, done / now / later by `stageIndex` (Running is done when `phase === 'done'`); Testing and Finalize greyed with `title="Coming later"`.
3. Links row: **Spec** (when `specVersion > 0`) → pane `spec`; **Plan** (when tasks exist) → pane `plan`; the branch in a mono `Chip` when `worktree`; `Review: <TASK_REVIEW_LABEL>` from `feature.gates.taskReview`.
4. Feature actions, by state (each a `Button`, posting through `useFeatureAct`; the error under them with `role="alert"`):
   - `requirements`: **Plan it** (primary; disabled with the hint `Claude saves a spec first` when `specVersion === 0`).
   - `planning`: **Re-plan**, **Back to requirements**. `plan_review`: **Re-plan**, **Back to requirements** (Start lives in the editor, Task 7). Re-plan with `tasksEdited` asks inline first: `You've edited the tasks. Replace them with a new plan?` **Replace** / **Keep mine**, and Replace posts `{ type: 'replan', confirmReplace: true }`.
   - **Pause** when `phase` is `planning` or `running` and not paused; **Resume** when paused, with the line `Paused`.
   - `blocked`: `Needs you: <reason>` and `blocked.detail`; **Retry**; **Continue anyway** when `blocked.retry === 'setup'`; **Nudge** when the reason is `stopped_without_finishing`.
   - `setup` present: `Setup: <command>` with its status (`running…` / `done` / `failed`) and the output in a `<details>` (`<pre>`).
   - `done`: `Branch <branch> has all <n> tasks approved.` and the worktree path (`displayPath`).
5. The task list: one `TaskRow` per task by `order`.
6. Bottom links: **Requirements chat** (when `requirementsSessionId`) and **Planning chat** (the last planner) → pane `session`.

`TaskRow`: a dot (`needs_you` for `your_review`/`needs_you`, `working` for `implementing`/`agent_review`/`fixing`, else `idle`), `<i> · <title>`, a status chip with `TASK_STATUS_LABEL`; highlighted when it is `currentTask`. Under it: session links (`sessionLinkLabel`, with ` ●` on the live one) → pane `session`; **Diff** when `startCommit` is set → pane `task` / `diff`; `reviewLine(task)` when defined. Actions:
- `your_review`: **Approve** (primary) and **Request changes…**.
- `needs_you`: `<REASON_LABEL>: <needsYou.detail>`, then **Retry**, **Request changes…**, **Approve anyway**, **Edit task** (opens the editor, Task 7), **Skip**, and **Nudge** when the reason is `stopped_without_finishing`.
- **Request changes…** opens a textarea `What should change?` with **Send** (disabled while blank) and **Cancel**; Send posts `{ type: 'request_changes', taskId, note }`.

- [ ] **Step 1: Write the failing tests** (`TaskPanel.test.tsx`, `TaskRow.test.tsx`):
  - stages: in `plan_review`, Planning is marked current (`aria-current="step"`), Testing has `title="Coming later"`.
  - `Plan it` disabled with no spec; enabled and posts `{ type: 'plan_it' }`.
  - Re-plan on an edited plan asks first; **Replace** posts `{ type: 'replan', confirmReplace: true }`; **Keep mine** posts nothing.
  - a server refusal (`ApiError(400, 'Sennit is starting a session; try again in a moment.')`) on Pause shows that text.
  - blocked by `setup_failed` shows **Retry** and **Continue anyway**; Continue posts `{ type: 'continue_anyway' }`.
  - `done` shows `Branch sennit/export-csv has all 3 tasks approved.`
  - TaskRow: no **Diff** link without `startCommit`; with it, clicking opens pane `{ kind: 'task', taskId, tab: 'diff' }`; session links read `implementer`, `review 1`, `fixer 1`, `review 2`; `your_review` → Approve posts `{ type: 'approve', taskId }`; Request changes' Send is disabled until a note is typed and posts the trimmed note; `needs_you` with `stopped_without_finishing` offers Nudge, posting `{ type: 'nudge' }`.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/feature` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(web): add the task panel with feature and task actions`

---

### Task 7: Editing tasks, and Start

**Files:**
- Create: `web/src/components/feature/TaskEditor.tsx`
- Modify: `web/src/components/feature/TaskPanel.tsx`, `TaskRow.tsx`
- Test: `web/src/components/feature/TaskEditor.test.tsx`

**Interfaces:**
- Consumes: `useFeatureAct` (Task 2).
- Produces: `TaskEditor({ feature, onClose }: { feature: FeatureView; onClose?: () => void })`; `toEdits(drafts: Draft[]): TaskEdit[]` exported for tests, where `Draft = TaskEdit & { key: string; locked: boolean }`.

Behaviour:
- In `plan_review` the panel shows the editor in place of the task list, always. In `preparing` and `running` the panel shows an **Edit tasks** button (and TaskRow's **Edit task** opens the same editor, scrolled to that task); `onClose` returns to the list.
- The draft is made once when the editor opens and is **not** replaced by later `feature.updated` events (Review Focus 3). Tasks whose status isn't `waiting` or `needs_you` are shown read-only and locked in place (the server's rule: started tasks lead, in order).
- Each editable task: **Title**, **Now**, **Want**, **Done when**, **Test first**, **Areas** (one per line), **Depends on** (checkboxes of the earlier tasks' numbers). Buttons: **Move up** / **Move down** (never above a locked task), **Delete**. **Add task** appends a blank one (no `id`).
- **Save** posts `{ type: 'set_tasks', tasks: toEdits(drafts) }` — every task, locked ones unchanged, in draft order; `areas` split on lines and trimmed, empties dropped; `testFirst` omitted when blank. The server's error text shows verbatim (it may be several lines: render with `white-space: pre-line`). Saving clears dirty.
- In `plan_review`: **Start** (primary). If the draft is dirty, Start saves first and only posts `{ type: 'start' }` when the save succeeded.

- [ ] **Step 1: Write the failing tests:**
  - `toEdits` keeps ids, drops blank `testFirst`, splits areas by line.
  - editing a title and Save posts `set_tasks` with the new title and every other task unchanged.
  - Add task then Save sends an entry without `id`; Delete removes it.
  - a locked (`approved`) task has no inputs and Move up on the task under it is disabled.
  - `it('keeps the draft when the feature updates mid-edit')`: type in a title, then `handleServerEvent({ type: 'feature.updated', feature: …status change… })`; the typed title is still in the field.
  - Start with a dirty draft posts `set_tasks` then `start`; when `set_tasks` fails, `start` is never posted and the error shows.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/feature/TaskEditor.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `npx vitest run web/src/components/feature` → PASS.
- [ ] **Step 5: Commit** `feat(web): edit the task list and start the run`

---

### Task 8: Review tabs: Diff · Implementer · Agent review

**Files:**
- Create: `web/src/components/feature/DiffView.tsx`, `DiffView.module.css`, `ReviewList.tsx`
- Modify: `web/src/components/feature/FeatureLeft.tsx` (the `task` pane), `web/src/styles/tokens.css` (diff tokens)
- Test: `web/src/components/feature/DiffView.test.tsx`, `ReviewList.test.tsx`, `FeatureScreen.test.tsx`

**Interfaces:**
- Consumes: `GET /api/features/:id/tasks/:taskId/diff` → `DiffFile[]`; `GET …/reviews` → `ReviewRecord[]`; `chatSessionFor` (Task 2).
- Produces: `DiffView({ featureId, taskId, version }: { featureId: string; taskId: string; version: string })` and `ReviewList({ featureId, taskId, version }: …same)`. `version` is a key that changes when the task changes (`${status}:${sessions.length}:${endCommit ?? ''}`), so both refetch.

The `task` pane: a heading `Task <i> · <title>`, then a tab list (`role="tablist"`) **Diff**, **Implementer**, **Agent review**; selecting a tab sets `featurePane.tab` (via `showFeature`). Implementer renders the chat of `chatSessionFor` (with the Composer); with no implementer session, `No implementer session yet.`

`DiffView`: loading → `Loading…`; error → the message and **Try again**; `[]` → `No changes`. Per file a `<details open>` whose `<summary>` is the path (`old → new` for renames) with `+<added> −<removed>`; `binary` → `Binary file, not shown`; `tooLarge` → `Too large to show here`; else hunks: the hunk header in muted mono, then each line in mono with `+`/`-`/space kept, added and removed lines on `--diff-add` / `--diff-del` backgrounds. New tokens in both themes: `--diff-add`, `--diff-del` (light: `#E6F4EA` / `#FBE9EC`; dark: `#1F3A2A` / `#43252C`).

`ReviewList`: newest first; per record `Pass <p> · round <r>` with `Clean` or `<k> issues`, then each issue: severity chip (`important` / `minor`), the file in mono, the problem text. No records → `No agent review yet.`

- [ ] **Step 1: Write the failing tests:**
  - DiffView: renders `src/csv.ts` with `+3 −1`; a `+` line has the added class and keeps its text; a renamed file shows `a.ts → b.ts`; binary and too-large files show their lines; `[]` shows `No changes`; a rejected fetch shows the error and **Try again** refetches; a new `version` refetches.
  - ReviewList: two records newest first; issue severity and file shown; empty → `No agent review yet.`
  - FeatureScreen: the `task` pane opens on Diff; clicking **Agent review** sets the pane's tab and shows ReviewList.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/feature` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(web): show a task's diff, its implementer and the agent review`

---

### Task 9: Delete a feature, and the notice it can leave

**Files:**
- Create: `web/src/components/feature/DeleteFeature.tsx`
- Modify: `web/src/components/feature/TaskPanel.tsx`, `web/src/components/App.tsx`
- Test: `web/src/components/feature/DeleteFeature.test.tsx`, `web/src/components/App.test.tsx`

**Interfaces:**
- Consumes: `POST /api/features/:id/delete { removeWorktree } → { worktreeError?: string }` (Task 1); `featureNotice` (Task 2).
- Produces: `DeleteFeature({ feature }: { feature: FeatureView })`; `NoticeStrip()` in `App.tsx`.

Behaviour: **Delete feature…** at the bottom of the panel opens an inline confirm: `Delete “<title>”? Its spec, tasks and reviews are deleted.` When `worktree` is set: a checkbox, checked by default, `Also remove its worktree at <displayPath(path)>`, and the line `The branch <branch> is kept: it holds the work.` Buttons **Delete** / **Cancel**. On 200: if `worktreeError` is set, store it in `featureNotice`. On an error: show it in the confirm (`role="alert"`); the feature was not deleted. `NoticeStrip` shows `featureNotice` above the middle column with `role="alert"` and a **Dismiss** button that clears it; it survives `feature.removed` and selection changes.

- [ ] **Step 1: Write the failing tests:**
  - the confirm names the branch and offers the worktree checkbox only when there is a worktree; Delete posts `{ removeWorktree: true }`, and `{ removeWorktree: false }` after unticking.
  - `it('keeps the worktree error on screen after the feature is gone')`: post resolves `{ worktreeError: "Sennit deleted the feature but couldn't remove its worktree at C:\\w\\x. …" }`, then `feature.removed` arrives; the App shows that text with **Dismiss**; Dismiss clears it.
  - a rejected delete (`ApiError(400, "Sennit can't find this feature's project to remove its worktree.")`) shows in the confirm and the feature stays selected.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/feature/DeleteFeature.test.tsx web/src/components/App.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(web): delete a feature and show a worktree it left behind`

---

### Task 10: Inbox: feature cards, the count, and where a tool card came from

**Files:**
- Create: `web/src/components/feature/FeatureCard.tsx`
- Modify: `web/src/components/Inbox.tsx`, `web/src/components/DecisionCard.tsx` (`Header`), `web/src/attention.ts`
- Test: `web/src/components/feature/FeatureCard.test.tsx`, `web/src/components/DecisionCard.test.tsx`, `web/src/attention.test.ts`

**Interfaces:**
- Consumes: `featureAttention` (shared), `REASON_LABEL`, `originLine` (Task 3), `showFeature` (Task 2).
- Produces: `featureCards(features: Record<string, FeatureView>): { feature: FeatureView; attention: Attention }[]` in `featureLabels.ts` (oldest `updatedAt` first, like decisions); `attentionCount(s: State): number` in `attention.ts` = `decisions.length + featureCards(s.features).length`.

Card: the kind as its title — `Plan review`, `Task review`, or `Needs you: <reason>` — then the feature title, the task as `<i> · <title>` when there is one, and **Open**. Open → plan review: `showFeature(id, { kind: 'live' })` and `panelOpen: true`; task review: `{ kind: 'task', taskId, tab: 'diff' }`; needs you: `{ kind: 'live' }` and `panelOpen: true`. The card has no answer buttons (answering happens in the panel). The inbox lists feature cards first, then decisions; the badge and the empty state count both. `watchAttention` sets the title from `attentionCount` and re-applies when `features` change. Tool-gate cards from a workflow session show `originLine(decision.origin, feature)` under the session link in `Header`.

- [ ] **Step 1: Write the failing tests:**
  - FeatureCard: a `plan_review` feature shows `Plan review` and the title; Open selects it with the panel open; a task in `your_review` shows `Task review` and `2 · Export endpoint`, and Open sets the `task`/`diff` pane.
  - Inbox: with one decision and one feature card the badge says 2 and `Nothing needs you right now.` is absent.
  - attention: `attentionCount` counts both; the title becomes `(2) Sennit`.
  - DecisionCard: a decision with `origin: { featureId: 'f1', taskId: 't2', role: 'implementer', kind: 'fixer' }` shows `Export CSV · task 2 · fixer`.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/feature/FeatureCard.test.tsx web/src/components/DecisionCard.test.tsx web/src/attention.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5: Commit** `feat(web): show feature cards in the inbox and where tool cards came from`

---

### Task 11: Settings: workflow gates and the setup command

**Files:**
- Create: `web/src/components/WorkflowSettings.tsx`
- Modify: `web/src/components/SettingsPage.tsx`
- Test: `web/src/components/WorkflowSettings.test.tsx`, `web/src/components/SettingsPage.test.tsx`

**Interfaces:**
- Consumes: `WorkflowSettings`, `TASK_REVIEW_LABEL`, `PLAN_REVIEW_LABEL` (Task 3).
- Produces: `WorkflowSettingsEditor({ value, projects, onChange }: { value: WorkflowSettings; projects: ProjectInfo[]; onChange: (next: WorkflowSettings) => void })`.

A **Features** section on the Settings page, after Tool gates, editing `draft.workflow` (saved with the rest by the page's Save):
- **Plan review** select (`Ask me` / `Go straight on`), **Task review** select (the four labels). Hint: `Changes apply to running features from their next step.`
- **Per project**: a project select (`Choose a project`), then for the chosen project: **Plan review** and **Task review** selects whose first option is `Use my setting (<current label>)` (choosing it removes that key), and **Setup command** (text, placeholder `e.g. npm install`, hint `Runs once in each new feature worktree.`). A blank setup command removes `setupCommand`; a project entry left with nothing in it is removed.

- [ ] **Step 1: Write the failing tests:**
  - changing Task review to `Agent only` calls `onChange` with `gates.taskReview: 'agent'`.
  - choosing a project and setting Plan review to `Go straight on` writes `projects[id].gates.planReview: 'auto'`; choosing `Use my setting…` again removes the key and the empty project entry.
  - typing `npm install` sets `setupCommand`; clearing it removes it.
  - SettingsPage: Save posts the draft including `workflow`.
- [ ] **Step 2:** `cd D:/projects/sennit && npx vitest run web/src/components/WorkflowSettings.test.tsx web/src/components/SettingsPage.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same → PASS; then the full suite `npx vitest run` and `npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(web): set workflow gates and the setup command in Settings`

---

### Task 12: Browser check at 1920 and 1366

**Files:** none in the repo unless a fix is needed (CSS fixes commit with `fix(web): …`).

Follow the memory note's harness (`%TEMP%\sennit-shot`, see `project-ui-needs-browser-check`): build with `npx vite build --outDir %TEMP%\sennit-shot\web --emptyOutDir` (never `dist/`), run a launcher through the PowerShell tool with a scratch `SENNIT_HOME`, a spare port and a refusing fake claude. Seed:
- a project with one plain session and two features: `Export CSV` in `running` with 4 tasks (approved, `your_review` with a `startCommit` and two review records, waiting, waiting), a worktree and a branch; `Fix login` in `plan_review` with 3 tasks.
- seed the review task's diff by making the feature's worktree a real temp git repo with two commits, so `GET …/diff` returns real files.

- [ ] **Step 1:** Screenshot at **1920×1080** and **1366×768**: the sidebar with both features and no workflow sessions; `Export CSV` selected live; its task 2 Diff tab; the Agent review tab; `Fix login`'s editor; Settings' Features section; the inbox with both feature cards. At 1366 also with the **Tasks** panel open.
- [ ] **Step 2:** Check: the panel sits beside the chat at 1920 and folds at 1366; nothing overflows horizontally; the panel and diff scroll on their own; the composer stays at the bottom; both themes readable (run light and dark).
- [ ] **Step 3:** Fix any layout bug found, re-shoot, run `npx vitest run`, commit the fix.
- [ ] **Step 4:** Show the user the screenshots before the final review.

---

## Final whole-branch review (after Task 12)

Brief the reviewer to exercise the **default** `agent_then_human` flow end to end, not only `human`: start → implementer → agent review with issues → fixer → clean review → your review (the diff opens) → Request changes → back through agent review → Approve → next task. Plan 2's last review found a cross-task race this way. Ask it to check, against the running harness or the fake-claude e2e (`test/e2e-workflow.test.ts`), that the panel's buttons match what the server accepts in each phase (`server/workflow/machine.ts`), and that a workflow session's decision card opens its feature.
