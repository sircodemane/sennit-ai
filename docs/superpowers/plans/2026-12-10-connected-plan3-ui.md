# Connected workstreams, plan 3: the UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The person sees at a glance what each feature waits on, what waits on it, the calls agents made for them and what landing needs, and answers task requests, escalations, small changes and ready-to-start tasks right in the inbox card.

**Architecture:** Everything here renders data plans 1 and 2 already put on `FeatureView` (`tasks[].dependsOn`, `requested`, `parked`, `requestedBy`, `ready`; `asks`, `calls`, `assessor`, `assessorSessionIds`, `landing`, `inbound`). The words are pure functions in a new `web/src/connections.ts` (names, wait lines, the strip, the sidebar line), tested without React. Components stay thin: a strip and a landing box in `TaskPanel`, extra lines in `TaskRow`, a new `AskCard` and `StartReadyCard` in the inbox, an amber dot state. No server change: every action used exists (`answer_ask`, `start_task`, `retry` with no task id, which restarts a failed assessor).

**Tech Stack:** React 19, CSS modules, zustand (`useSennit`), Vitest + Testing Library (jsdom), headless Edge for the screenshot check.

**Spec:** `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, section **UI** (and **The message stream → Delivery** for the plan-review inbound list). Mockups, option A each: `.superpowers/brainstorm/16968-1796953236/content/panel-connections.html`, `inbox-cards.html`, `sidebar-line.html`. Plans 1 and 2 (`docs/superpowers/plans/2026-12-10-connected-plan1-dependencies.md`, `…-plan2-messages.md`) are built; their types are in `shared/workflow.ts`.

**This is plan 3 of 3.**

## Global Constraints

- Colours only from `web/src/styles/tokens.css`. Amber (waiting) is `--warn` on `--warn-bg`; "small, in scope" is `--ok`. No new tokens, so dark mode and accents keep working.
- Panel width 380px, inbox column 316px, sidebar 264px: nothing new may widen them. Long titles ellipsize or wrap; they never push buttons off the card.
- No tabs and no folds in the task panel (spec). The full message log is not built.
- Another feature is named by its **project's name** when it is in another project ("DAWGS"), by its **title** when it is in the same project (two features of one project would read the same otherwise). One helper, `otherName`, decides this everywhere.
- Only offer buttons the server accepts in that state (the panel's existing rule). Answering a card goes through `useFeatureAct(featureId).act(...)`; an error shows in the card (`role="alert"`) and the card stays.
- Never build into `dist/` and never touch `~/.sennit` or port 7373 (the user runs Sennit from them).
- Vitest from `D:/projects/sennit` (upper-case drive letter): `cd D:/projects/sennit && npx vitest run <file>`.

## Review Focus

1. **An upstream feature deleted or not in the store yet** (the store fills in as events arrive). Every wait line and chip falls back to plain words ("a deleted feature"), never throws or prints a raw `f1/t3` ref. Tests in Task 1.
2. **A feature with several asks at once** (a request and an escalation). Each ask is its own card; answering one leaves the other. Today's one-card-per-feature `featureCards` would hide the second. Tests in Task 1 and Task 4.
3. **A card answered after its feature moved on** (the server refuses with "out of date" or the ask is gone). The error shows in the card and the buttons come back; a card whose ask left the store disappears. Test in Task 4.
4. **A paused feature whose task is blocked.** It reads "paused · …" with the idle dot, as today; amber means only "waiting, nothing for you to do". Test in Task 2.
5. **Long names in narrow columns** (a 60-character feature title in a chip, a card's top line). Checked in the screenshot pass, Task 6, with a seeded long title.

---

## File Structure

| File | Change |
|---|---|
| `web/src/connections.ts` (new) + test | `otherName`, `refInfo`, `waitLine`, `waitedOnBy`, `requestLines`, `connections`, `waitingOn`, `featureLine` |
| `web/src/featureLabels.ts` + test | `featureDot` waiting state, `featureCards` one card per ask with ranks, `inboundLine`, assessor headings |
| `web/src/components/StatusDot.tsx`, `.module.css` | `waiting` state (amber ◐) |
| `web/src/components/feature/FeatureRow.tsx` + test | waiting line in amber |
| `web/src/components/feature/TaskPanel.tsx`, `TaskPanel.module.css` + test | strip, landing box, inbound list at plan review, feature-level calls, assessor line and Retry, assessment chat links, requested-task editor slot |
| `web/src/components/feature/TaskRow.tsx` + test | linked wait line, waited-on-by, calls made with why, request/parked/requested-by lines |
| `web/src/components/feature/AskCard.tsx` (new), `AskCard.module.css` (new) + test | the four ask cards and the ready-to-start card |
| `web/src/components/feature/RequestEditor.tsx` (new) + test | Edit… on a task request: the proposed task as a form, Accept |
| `web/src/components/feature/TaskEditor.tsx` | export `FIELDS` for RequestEditor |
| `web/src/components/Inbox.tsx`, `web/src/store.ts` | render the new cards; `askEdit` state |

---

### Task 1: The words (pure)

**Files:**
- Create: `web/src/connections.ts`, `web/src/connections.test.ts`
- Modify: `web/src/featureLabels.ts`, `web/src/featureLabels.test.ts`

**Interfaces:**
- Consumes: `FeatureView`, `Task`, `StreamMessage`, `Attention`, `parseRef`, `isExternalRef`, `taskNumber`, `currentTask`, `featureProgress`, `TASK_STATUS_LABEL` from `shared/workflow.ts`; `ProjectInfo` from `shared/types.ts`.
- Produces (in `web/src/connections.ts`), with `type Features = Record<string, FeatureView>`:
  - `otherName(self: FeatureView, other: FeatureView, projects: ProjectInfo[]): string`. Other project → that project's `name` (fallback: other's title); same project → `other.title`.
  - `refInfo(features: Features, ref: string): { feature?: FeatureView; task?: Task; n?: number }` (moved from `TaskRow.refTarget`, same behaviour).
  - `waitLine(self, ref, features, projects): { text: string; featureId?: string }`. Text: `` `${name} · task ${n}: ${task.title}, which ${state}` ``, with `state` from the table in Step 1 (not `TASK_STATUS_LABEL`, whose words don't read after "which"). Unknown feature → `{ text: 'a deleted feature' }`; known feature, unknown task → `` `${name} · a removed task` ``.
  - `waitedOnBy(self: FeatureView, taskId: string, features, projects): string[]`, e.g. `'BHE · task 1 waits on this'`, one per dependent task not approved or skipped, in other features ordered by title then task number.
  - `requestLines(task: Task): string[]`: per `requested` entry with `state: 'pending'`: `` `Asked ${r.targetTitle} for "${r.title}"; waiting for an answer` ``; plus `'Finished for now; carries on when its request is done'` when `task.parked`. (A declined one already shows as the task's needs-you.)
  - `type Connection = { featureId: string; label: string; waiting: boolean }`; `connections(self, features, projects): { up: Connection[]; down: Connection[] }`. One per other feature (deduplicated), in first-seen task order. Up, from every external `dependsOn` of `self`'s tasks: label `` `← waits on ${name} · ${feature.title}` `` while any referenced task there is not approved (`waiting: true`), else `` `← uses ${name} · ${feature.title}` `` (`waiting: false`). Down, from every other feature with a task not approved/skipped whose `dependsOn` names one of `self`'s tasks: `` `→ ${name} · ${feature.title} waits on this` `` (`waiting: false`). When `name === feature.title` (same project) the label is just `` `← waits on ${name}` `` / `` `→ ${name} waits on this` ``. Features missing from the store are left out.
  - `waitingOn(self, features, projects): string[]`: the names `self`'s current task waits on (unmet external refs, then pending requests' `targetTitle`), deduplicated; `[]` unless the current task is `blocked` or `parked`.
  - `featureLine(self, features, projects): string`: when not `blocked`, not `paused`, phase `running` and `waitingOn` is non-empty: `` `task ${n}/${total} · waiting on ${names.join(', ')}` ``. Otherwise `featureProgress(self)`.
- Produces (in `web/src/featureLabels.ts`):
  - `featureDot(f, sessions): SessionState | 'waiting'`: after the attention and paused/done checks, `'waiting'` when phase is `running`, nothing live, and the current task is `blocked` (without `ready`) or `parked`.
  - `type InboxCard = { feature: FeatureView; attention: Attention }`; `featureCards(features): InboxCard[]` returns, per feature, its `featureAttention` card when that isn't an ask, plus one `{ kind: 'ask', askId }` card per entry of `asks`. Sorted by rank, then oldest first (`ask.at` for asks, `feature.updatedAt` otherwise). Rank: `needs_you`, `plan_review`, `task_review` = 0; `ask` = 1; `start_ready` = 2; `push` = 3 (spec: below needs-you and review, above push).
  - `inboundLine(m: StreamMessage): string`, person-facing (no ids): approved → `` `${from} approved "${taskTitle}"` ``; plan_changed → `` `${from} changed its plan` `` plus `: added "a"; removed "b"; edited "c"` when any, or `` `${from} saved a new spec` `` when only `specVersion`; announce → `` `${from}: ${summary}` ``; task_request → `` `${from} asks for "${title}"` ``; overlap → `` `${from} changed files this plan touches: ${files.join(', ')}` ``. `from` = `m.from.title`.
  - `sessionHeading` and `originLine` handle `kind: 'assessor'`: `'Assessment'` and `` `${f.title} · assessment` `` (today they fall into the task branch and print "Task 0 ·  · assessor").

- [ ] **Step 1: Write the failing tests**

Wait-line states (exact): approved → never shown (met); `waiting`/`blocked` → `which hasn't started`; `implementing`/`fixing` → `which is being built`; `agent_review` → `which is in agent review`; `your_review` → `which is in review`; `needs_you` → `which needs you`; `skipped` → `which was skipped`. A paused upstream feature, whatever the status, → `which is paused`.

```ts
// web/src/connections.test.ts — fixtures: projects [{id:'pd',name:'DAWGS'},{id:'pc',name:'BloodHound CE'}];
// dawgs = featureView({ id:'fd', projectId:'pd', title:'Add the query option', tasks:[t1 approved, t2, t3 agent_review "Add the query option"] })
// bhce  = featureView({ id:'fc', projectId:'pc', tasks:[t1 approved, t2 blocked dependsOn ['fd/t3']] })
it('names another project by its name and the same project by the title', () => {
  expect(otherName(bhce, dawgs, projects)).toBe('DAWGS')
  expect(otherName(bhce, featureView({ id: 'fx', projectId: 'pc', title: 'Fix ingest' }), projects)).toBe('Fix ingest')
})
it('says what a blocked task waits on, and how that task is doing', () => {
  expect(waitLine(bhce, 'fd/t3', features, projects)).toEqual({ text: 'DAWGS · task 3: Add the query option, which is in agent review', featureId: 'fd' })
  // dawgs paused → '…, which is paused'; t3 needs_you → '…, which needs you'
})
it('falls back to words for a feature or task the store does not have', () => {
  expect(waitLine(bhce, 'gone/t1', features, projects)).toEqual({ text: 'a deleted feature' })
  expect(waitLine(bhce, 'fd/t9', features, projects).text).toBe('DAWGS · a removed task')
})
it('lists who waits on a task', () => {
  expect(waitedOnBy(dawgs, 't3', features, projects)).toEqual(['BloodHound CE · task 2 waits on this'])
  // once bhce t2 is approved → []
})
it('builds the strip both ways, one chip per feature', () => {
  expect(connections(bhce, features, projects).up).toEqual([{ featureId: 'fd', label: '← waits on DAWGS · Add the query option', waiting: true }])
  expect(connections(dawgs, features, projects).down).toEqual([{ featureId: 'fc', label: `→ BloodHound CE · ${bhce.title} waits on this`, waiting: false }])
  // t3 approved → up label '← uses DAWGS · Add the query option', waiting false; a ref to a missing feature → no chip
})
it('words pending requests and a parked task', () => {
  expect(requestLines(task({ parked: true, requested: [{ id: 'r', projectId: 'pd', featureId: 'fd', targetTitle: 'Add the query option', title: 'Support a limit', state: 'pending' }] })))
    .toEqual(['Asked Add the query option for "Support a limit"; waiting for an answer', 'Finished for now; carries on when its request is done'])
})
it('says what the sidebar line waits on, only while running and not paused', () => {
  expect(featureLine(bhce, features, projects)).toBe('task 2/2 · waiting on DAWGS')
  expect(featureLine({ ...bhce, paused: { resume: { kind: 'none' } } }, features, projects)).toBe('paused · task 2/2 · blocked')
  // a parked task with a pending request to a new feature → 'task 1/1 · waiting on a new feature in DAWGS'
})
// web/src/featureLabels.test.ts
it('gives a blocked feature the waiting dot, but not when paused or ready', () => { /* 'waiting'; paused → 'idle'; ready → 'needs_you' */ })
it('makes one card per ask, ranked below needs-you and reviews and above push', () => {
  // feature A: task your_review + asks [a1, a2]; feature B: push pending under ask gate; feature C: asks [a3] older than a1
  expect(featureCards(fs).map((c) => c.attention.askId ?? c.attention.kind)).toEqual(['task_review', 'a3', 'a1', 'a2', 'push'])
})
it('words inbound messages for the person', () => {
  expect(inboundLine(msg({ kind: 'plan_changed', added: ['A'], removed: [], edited: ['B'] }))).toBe('DAWGS changed its plan: added "A"; edited "B"')
})
it('heads assessor sessions', () => {
  expect(sessionHeading(f, { featureId: 'f1', role: 'assessor', kind: 'assessor' }, false)).toBe('Assessment')
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run web/src/connections.test.ts web/src/featureLabels.test.ts`
Expected: FAIL (module and functions missing).

- [ ] **Step 3: Implement `web/src/connections.ts` and the `featureLabels.ts` changes.** `featureLine` moves out of `featureLabels.ts` (delete the `featureProgress` alias; `FeatureRow` switches import in Task 2). Keep `featureDot`'s return type change compiling: `StatusDot` takes the wider type in Task 2, so in this task widen `StatusDot`'s prop type only (`state: SessionState | 'waiting'`, label `'waiting'`, no style yet).

- [ ] **Step 4: Run the tests and the typecheck**

Run: `cd D:/projects/sennit && npx vitest run web/src/ && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add web/src/connections.ts web/src/connections.test.ts web/src/featureLabels.ts web/src/featureLabels.test.ts web/src/components/StatusDot.tsx
git commit -m "feat(web): words for connections, waits, ask cards and inbound messages"
```

---

### Task 2: The sidebar's waiting dot and line

**Files:**
- Modify: `web/src/components/StatusDot.tsx`, `web/src/components/StatusDot.module.css`, `web/src/components/feature/FeatureRow.tsx`, `web/src/components/SessionRow.module.css`
- Test: `web/src/components/feature/FeatureRow.test.tsx`

**Interfaces:**
- Consumes: `featureDot`, `featureLine` (Task 1); `useSennit((s) => s.features)`, `s.projects`.
- Produces: `StatusDot` state `'waiting'`: a 10px circle, left half `--warn`, right half transparent, 1.5px `--warn` border (◐), `aria-label` and `title` "waiting". `FeatureRow` gives its line `data-waiting` and the class `styles.waiting` (`color: var(--warn)`) when the dot is `'waiting'`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('shows a blocked feature as waiting, in amber words', () => {
  // store: dawgs + bhce from Task 1's fixtures, projects set
  render(<ul><FeatureRow feature={bhce} /></ul>)
  expect(screen.getByRole('img', { name: 'waiting' })).toBeTruthy()
  expect(screen.getByText('task 2/2 · waiting on DAWGS').hasAttribute('data-waiting')).toBe(true)
})
it('a paused blocked feature stays idle and says paused', () => { /* img 'idle'; 'paused · task 2/2 · blocked' */ })
```

- [ ] **Step 2: Run to see them fail**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/feature/FeatureRow.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** the dot style (`.waiting { border: 1.5px solid var(--warn); background: linear-gradient(90deg, var(--warn) 50%, transparent 50%); }`) and the row.

- [ ] **Step 4: Run to see them pass**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/ && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): a waiting dot and line for features blocked on another`

---

### Task 3: The task panel: strip, rows, calls, landing

**Files:**
- Modify: `web/src/components/feature/TaskPanel.tsx`, `TaskPanel.module.css`, `TaskRow.tsx`
- Test: `web/src/components/feature/TaskPanel.test.tsx`, `TaskRow.test.tsx`

**Interfaces:**
- Consumes: `connections`, `waitLine`, `waitedOnBy`, `requestLines`, `refInfo` (Task 1), `inboundLine` (Task 1), `showFeature`, `openFromPanel`.
- Produces, in panel order (title, stages, **strip**, links, push, actions, tasks, **feature-level calls**, **inbound**, **Before you land**, chat links, delete):
  - **`Strip`**: under `Stages`, a `<nav aria-label="Connections">` of buttons (chip-shaped, `data-waiting` when `waiting`, amber via `--warn`/`--warn-bg`; others `--chip`). Each calls `showFeature(c.featureId)` then sets `panelOpen: true`. Rendered only when `up` or `down` has entries.
  - **`TaskRow`** additions, after the review line, in this order:
    - For a `blocked` task (any phase, not only running, so plan review shows it too): one line per unmet external ref, `Waiting on ` + a link button with `waitLine(...).text` (`data-wait`, amber text; button only when `featureId` is set; it opens that feature like the strip). Replaces today's `waitingOn` lines.
    - `requestLines(task)`, muted.
    - `task.requestedBy` → muted `` `Requested by ${otherName(...)} · task ${n}` `` (n from `refInfo`; when the feature is missing from the store, `` `Requested by ${requestedBy.title}` ``).
    - `waitedOnBy(...)`, muted.
    - Each `feature.calls` entry with this `taskId`: `<p className={styles.call}>` (`border-left: 2px solid var(--line); padding-left: 8px`) `Call made: ${text} ` + a `why` link button opening `{ kind: 'session', sessionId: call.sessionId }` via `openFromPanel`.
  - **`Calls`**: calls with no `taskId` (or a `taskId` no longer in the list), under a small heading "Calls made", same line style.
  - **`Inbound`**: in `requirements`, `planning` and `plan_review` only, when `feature.inbound` is non-empty: heading "From other features", one muted line per `inboundLine(m)`, and in plan review the hint "Re-plan if these change the plan."
  - **`Landing`**: when `feature.landing.length > 0`: heading "Before you land", a box (`background: var(--rail); border-radius: var(--r-row); padding: 7px 9px; font-size: 12px`) with one `<p>` per note.
  - **`FeatureActions`** additions: `assessor?.status` `starting`/`running` → muted "Checking changes from other features…" with an `Assessment` link to its session when it has one; `failed` → the needs line `Needs you: assessment failed` with `assessor.error` as detail and a primary **Retry** (`{ type: 'retry' }`).
  - **`ChatLinks`**: plus one link per `assessorSessionIds` entry, `Assessment` (or `Assessment ${i + 1}` when there are several).

- [ ] **Step 1: Write the failing tests**

```tsx
// TaskRow.test.tsx (store holds dawgs, bhce, projects; replace the old 'Waiting on f2 · task 1' expectations)
it('links a blocked task to what it waits on', async () => {
  show(bhceT2, bhceOver)
  await userEvent.click(screen.getByRole('button', { name: 'DAWGS · task 3: Add the query option, which is in agent review' }))
  expect(useSennit.getState().selectedFeatureId).toBe('fd')
})
it('says which tasks elsewhere wait on this one', () => { /* dawgs t3 row → 'BloodHound CE · task 2 waits on this' */ })
it('shows calls made on the task with a why link to the assessment', async () => {
  // feature.calls [{ id:'c1', text:'used Query.Execute', taskId:'t1', sessionId:'as1', messageIds:[1], at }]
  expect(screen.getByText(/Call made: used Query.Execute/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'why' }))
  expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'as1' })
})
it('shows a pending request, a parked task and who requested a task', () => { /* requestLines text; 'Requested by BloodHound CE · task 2' */ })
// TaskPanel.test.tsx
it('shows the connection strip, amber while waiting', () => {
  expect(within(screen.getByRole('navigation', { name: 'Connections' })).getByRole('button', { name: '← waits on DAWGS · Add the query option' }).hasAttribute('data-waiting')).toBe(true)
})
it('shows landing notes under Before you land', () => { /* landing ['Contains sennit/x; land after it.'] */ })
it('lists inbound messages at plan review, not while running', () => {})
it('a failed assessment needs you and offers Retry', async () => { /* posts { type: 'retry' } */ })
it('links each assessment session', () => {})
```

- [ ] **Step 2: Run to see them fail**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/feature/TaskRow.test.tsx web/src/components/feature/TaskPanel.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** the components above. `TaskRow` drops its local `refTarget` for `refInfo`; the Remove-dependency button labels use `otherName` too (`Remove dependency on DAWGS`).

- [ ] **Step 4: Run to see them pass**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/feature/ && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): connections, waits, calls made and landing notes in the task panel`

---

### Task 4: Answer-in-card inbox cards

**Files:**
- Create: `web/src/components/feature/AskCard.tsx`, `AskCard.module.css`, `AskCard.test.tsx`
- Modify: `web/src/components/Inbox.tsx`, `web/src/components/feature/FeatureCard.tsx`, `web/src/store.ts`

**Interfaces:**
- Consumes: `featureCards` and `askTitle` (Task 1 / plan 2), `otherName`, `waitLine`, `useFeatureAct`, `showFeature`, `useMinuteClock` and the relative-age helper `DecisionCard` uses.
- Produces:
  - `store.ts`: `askEdit: { featureId: string; askId: string } | null` (initial `null`).
  - `AskCard({ feature, ask }: { feature: FeatureView; ask: Ask })`, root `data-ask-card={ask.id}` `data-kind={ask.kind}`, layout from the mockup: a top line (`` `${projectName} · ${feature.title}` ``, ellipsized, and the age of `ask.at` at the right), the kind (`askTitle`), the body, buttons. Body and buttons by kind:
    - `task_request`: a quote box (`--code` background) with the task title and `` `Why: ${why}` `` below in muted; a size chip when `size` is set (`small` → "small, in scope", `--ok`; `changes_plan` → "changes the plan", `--warn`) and `sizeNote` under it; when `placement.reason` is set, a muted `` `Goes in as task ${position}: ${reason}` ``. Buttons: **Accept** (primary; `answer_ask` accept, no task), **Edit…** (sets `askEdit`, then `showFeature(feature.id)` and `panelOpen: true`), **Decline…** (opens a note box: label "Why? (BHCE sees this)" with the requester's `otherName`; **Decline** posts `answer_ask` decline with the trimmed note, or no note when blank; **Cancel**), **Open**.
    - `escalation`: body `reasoning`, then `suggestion` when non-empty. Buttons: **Apply suggested edits** (primary, only when `edits.length > 0`; accept), **Open** (the assessor session: `showFeature(feature.id, { kind: 'session', sessionId: ask.sessionId })`), **Dismiss** (decline).
    - `apply_calls`: one line per call. Buttons: **Apply** (primary; accept), **Open** (assessor session), **Dismiss** (decline).
    - `new_feature`: body `` `Task ${n} asked for "${task.title}". Why: ${why}` `` (n from `taskNumber(feature, ask.taskId)`). Buttons: **Start a new feature** (primary; accept), **Open**, **Dismiss** (decline).
  - `StartReadyCard({ feature, taskId })`: kind `` `Ready to start task ${n}` ``, body one line per external ref of that task: `` `${otherName} task ${m} → approved` ``, buttons **Start** (primary; `start_task`) and **Open**.
  - `Inbox` maps cards: `kind: 'ask'` → `AskCard` (key `ask.id`), `start_ready` → `StartReadyCard`, the rest → `FeatureCard` (key `` `${feature.id}:${kind}` ``). The badge counts cards.
  - `FeatureCard` drops its `ask` branch (Inbox no longer sends asks to it).
  - Busy: all buttons disabled while `busy`; the error under the buttons; the card leaves on its own when the ask leaves the store.

- [ ] **Step 1: Write the failing tests**

```tsx
it('accepts a task request in the card', async () => {
  const post = posted()
  renderCard(requestAsk({ size: 'small' }))
  expect(screen.getByText('small, in scope')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Accept' }))
  expect(post).toHaveBeenCalledWith('/api/features/fd/actions', { type: 'answer_ask', askId: 'a1', answer: 'accept' })
})
it('declines with an optional note', async () => { /* Decline… → type → Decline → { answer: 'decline', note: 'not now' } */ })
it('Edit… opens the feature with the request in the panel', async () => {
  expect(useSennit.getState()).toMatchObject({ askEdit: { featureId: 'fd', askId: 'a1' }, selectedFeatureId: 'fd', panelOpen: true })
})
it('offers Apply suggested edits only when there are edits', () => {})
it('opens the assessment from an escalation', async () => { /* featurePane { kind: 'session', sessionId: 'as1' } */ })
it('applies or dismisses small changes', async () => {})
it('starts a ready task from its card', async () => { /* { type: 'start_task', taskId: 't2' }; 'DAWGS task 3 → approved' */ })
it('keeps the card and shows the server refusal', async () => {
  vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(409, 'This card is out of date.'))
  // click Apply → role alert 'This card is out of date.'; Apply enabled again
})
it('shows two cards for a feature with two asks', () => { /* render <Inbox/> with one feature, asks [a1, a2] → two [data-ask-card] */ })
```

(Use the real path and error class from `web/src/api.ts` and `featureActions.ts`; the strings above show intent.)

- [ ] **Step 2: Run to see them fail**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/feature/AskCard.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** `AskCard`, `StartReadyCard` (same file), the CSS (reuse `DecisionCard.module.css` for `card`, `kind`, `btns`; `AskCard.module.css` for `top`, `quote`, `size`, `body`), the Inbox change and `askEdit`.

- [ ] **Step 4: Run to see them pass**

Run: `cd D:/projects/sennit && npx vitest run web/src/ && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): answer task requests, escalations, small changes and ready tasks in the inbox`

---

### Task 5: Edit… a requested task

**Files:**
- Create: `web/src/components/feature/RequestEditor.tsx`, `RequestEditor.test.tsx`
- Modify: `web/src/components/feature/TaskPanel.tsx`, `TaskEditor.tsx` (export `FIELDS`)

**Interfaces:**
- Consumes: `askEdit` (Task 4), `FIELDS` from `TaskEditor.tsx`, `ProposedTask`.
- Produces: `RequestEditor({ feature, ask, onClose }: { feature: FeatureView; ask: TaskRequestAsk; onClose: () => void })`: heading `` `Task requested by ${ask.from.title}` ``, the why (muted), the five `FIELDS` plus Areas (one per line) prefilled from `ask.task`, and **Accept** (primary; posts `answer_ask` accept with `task` = the edited fields, areas trimmed with empties dropped, blank `testFirst` left out; disabled while title, now, want or doneWhen is blank) and **Cancel**. Success or Cancel → `onClose`. `TaskPanel` renders it above the task list while `askEdit.featureId === feature.id` and the ask is still in `feature.asks`; `onClose` sets `askEdit: null`. An `askEdit` whose ask has gone renders nothing (and is cleared).

- [ ] **Step 1: Write the failing tests**

```tsx
it('accepts the request with the edited task', async () => {
  // change Title to 'Support a page limit'; Accept
  expect(post).toHaveBeenCalledWith(path, { type: 'answer_ask', askId: 'a1', answer: 'accept', task: { title: 'Support a page limit', now: 'n', want: 'w', doneWhen: 'd', areas: ['dawgs/query'] } })
  expect(useSennit.getState().askEdit).toBeNull()
})
it('will not accept with a blank required field', () => {})
it('the panel shows it only while the ask exists', () => {})
```

- [ ] **Step 2: Run to see them fail**

Run: `cd D:/projects/sennit && npx vitest run web/src/components/feature/RequestEditor.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** it.

- [ ] **Step 4: Run to see them pass**

Run: `cd D:/projects/sennit && npx vitest run web/src/ && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): edit a requested task before accepting it`

---

### Task 6: Browser screenshot check

jsdom does no layout, so this pass looks at the real thing. It also covers plan 1's `TaskRow` UI, which never had one.

**Files:**
- Create (outside the repo, never committed): `%TEMP%\sennit-shot3\` launcher and Edge driver. Reuse the approach in `%TEMP%\sennit-shot` (`launch2.ts`, `shot2.mjs`) if it is still there.
- Modify: whatever CSS the screenshots show is wrong, with a test where a jsdom test can pin it.

**Steps:**

- [ ] **Step 1: Build into a scratch folder:** `cd D:/projects/sennit && npx vite build --outDir "$TEMP/sennit-shot3/web" --emptyOutDir`. Never `dist/`.
- [ ] **Step 2: Seed a scratch `SENNIT_HOME`** with three projects (DAWGS, BloodHound CE, BloodHound Enterprise) and, through `FeatureStore` on the scratch `sennit.db`, the mockup's features: DAWGS "Add the query option" (task 3 `agent_review`, an `escalation` ask with edits, and a `task_request` ask sized `changes_plan` with a placement reason); BHCE "Use the new query option" (task 1 approved with a call made, task 2 `blocked` on DAWGS task 3 with a call, task 3 waiting that BHE task 1 depends on, `landing` from a snapshot link, a second feature with a 60-character title); BHE "Enterprise query UI" (task 1 blocked on BHCE task 3, a `ready` task to give a start-ready card, an `apply_calls` ask); one feature at plan review with two inbound messages. Check after launch that `restarted` didn't pause the blocked ones (it pauses only live work); if it did, seed them without `live`.
- [ ] **Step 3: Launch** with `createSennit` from `server/app.ts`, `staticDir` the scratch build, the scratch home, a spare port (not 7373), and a `claudeCommand`/`resolveClaude` that refuses, started through the PowerShell tool in the background.
- [ ] **Step 4: Screenshot** with headless Edge at 1440×900 and at 1280×800, light and dark: the sidebar; BHCE's panel (strip, linked wait line, calls, landing box); DAWGS's panel; the inbox with all five card kinds; a card's Decline… box open; RequestEditor open; the plan-review feature's inbound list. Don't click anything that would start a session (Accept, Start, Retry, Apply).
- [ ] **Step 5: Compare each shot with its mockup** (option A) and the Global Constraints: no horizontal overflow in the 380/316/264px columns, long titles ellipsized, amber readable in dark mode, chips wrapping cleanly, card buttons wrapping rather than overflowing. Fix what's off; rerun the affected shots.
- [ ] **Step 6: Stop the scratch server**, run `cd D:/projects/sennit && npm test && npm run typecheck` (expected: all pass), and commit any fixes — `fix(web): layout fixes from the connected-workstreams screenshot pass`. Attach the final screenshots' paths in the task report.
