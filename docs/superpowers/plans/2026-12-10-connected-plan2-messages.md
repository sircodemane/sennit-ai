# Connected workstreams, plan 2: the message stream, the assessor and task requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Features tell each other about approved work, plan changes and announcements through a message stream Sennit routes. A short read-only assessor absorbs or escalates what affects a running feature. An agent can request a task from another feature, and Sennit warns about likely merge conflicts within one repo.

**Architecture:** Messages live in two new tables (`messages`, `message_recipients`) behind a `MessageStore`. Routing, area matching, plan diffs and the anti-loop trail are pure functions in a new `server/workflow/stream.ts`. The runner writes messages when it sees approvals and plan changes, and delivers them into a feature's next session. A debounced batcher starts an assessor. The assessor is a new role whose session runs beside the feature's `live` session, never in place of it. The machine tracks it as `feature.assessor`. What needs the person (task requests, escalations, changes waiting on the `absorbChanges` gate) becomes an **ask** on the feature: a card answered with the new `answer_ask` action.

**Tech Stack:** TypeScript on Node 24 (`node:sqlite`), Vitest, git CLI, the fake Claude (`test/fake-claude/fake-claude.mjs`), React (labels and gate selects only).

**Spec:** `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`. Sections: The message stream, The assessor, Requesting a task from another feature, Conflict warnings, Gates (`absorbChanges`, `taskRequests`), Sennit's tools for agents. Plan 1 (`docs/superpowers/plans/2026-12-10-connected-plan1-dependencies.md`) is built. Its types, `deps.ts` and the runner's `world()`/`notifyDependents` are the base here.

**This is plan 2 of 3.** Plan 3 is the UI: the panel strip, inline waits, calls made on tasks, answer-in-card inbox cards and the sidebar's waiting dot. This plan adds only the labels and selects the new types require, and the data plan 3 renders (`asks`, `calls`, `inbound`).

## Global Constraints

- Cross-platform: paths with `path` functions. File paths and areas are compared slash-insensitively, and case-insensitively on Windows.
- Existing data reads unchanged: features without `asks`, `calls`, `assessor`; tasks without `requested`, `parked`, `requestedBy`; a database at version 1 migrates to 2 with a backup (the existing `migrate`).
- Only Sennit sets a task's status, writes messages' recipients and routes messages. Agents never choose recipients. Every tool input is validated by the server.
- Sennit never resumes agent work on its own after a restart: an assessor that was running comes back as not running. Its messages are assessed again when the next message arrives or the person presses Resume.
- An assessor is read-only: the `files` group and `Skill` are blocked for it (`READ_ONLY_ROLES`).
- Never interrupt a turn to deliver a message: a live session hears from the assessor with send mode `later` (runs as its own turn after the current one; `spikes/stream-json/FINDINGS.md` row 10).
- A requested task joins another feature only through the `taskRequests` gate; no agent edits another feature's tasks.
- Gate defaults: `absorbChanges: 'auto'`, `taskRequests: 'ask'`.
- Assessor batching: quiet period 30 s (`ASSESS_QUIET_MS = 30_000`), at most 120 s from the first message of a batch (`ASSESS_MAX_WAIT_MS = 120_000`), one assessor per feature at a time.
- Vitest from `D:/projects/sennit` (upper-case drive letter): `cd D:/projects/sennit && npx vitest run <file>`.

## Review Focus

1. **The target of a pending request is deleted.** The requesting task goes to needs you (`request_declined`, "<title> was deleted"); it does not wait forever. Test in Task 9.
2. **Two features absorbing each other's changes in a loop.** A's assessor edits A's plan, and the edit reaches B; B's assessor edits B's plan, and that edit reaches A. A is in the trail, so no assessor starts on A again. Tests in Task 3 (pure) and Task 8 (runner).
3. **Sennit restarts while an assessor runs.** No assessor starts by itself after the restart. Its messages go back to waiting, and the next message or Resume starts one. Tests in Task 5 (machine) and Task 8 (runner).
4. **A card accepted after its task started.** The suggested edits name a task that is now implementing. Accept is refused with "out of date", nothing changes, and the card stays to dismiss. Test in Task 8.
5. **A requested task accepted on a done feature.** The feature reopens and runs the task in the same clone, and push back carries on. The requester resumes once it is approved. Test in Task 9.

---

## File Structure

| File | Change |
|---|---|
| `shared/workflow.ts` | assessor role/kind, two gates, reasons, message and ask types, task and feature fields, `answer_ask`, attention `ask` |
| `server/store/settings.ts` | validate `absorbChanges`, `taskRequests` |
| `server/workflow/actions.ts` | parse `start_task`, `remove_dependency` (missing since plan 1) and `answer_ask` |
| `web/src/featureLabels.ts`, `web/src/components/WorkflowSettings.tsx`, `web/src/components/feature/FeatureCard.tsx` | labels and selects the types require |
| `server/db/migrations.ts` + test | schema v2: `messages`, `message_recipients` |
| `server/workflow/messageStore.ts` (new) + test | reading and writing messages |
| `server/workflow/stream.ts` (new) + test | routing, assess decision, overlaps, area matching, plan diff, trail, message lines |
| `server/workflow/deps.ts`, `server/workflow/tasks.ts` + tests | `placeRequested`; `patchTasks` |
| `server/workflow/tools.ts` + test, `server/gates/builtin.ts` | `announce`, `request_task`, `report_assessment`; assessor role read-only |
| `server/workflow/machine.ts` + test | assessor run, asks, calls, requests, parking, send `later` |
| `server/workflow/messages.ts` + test, `server/workflow/prompts/assessor.md` (new), `planning.md`, `implementer.md` | first-message sections; the assessor brief |
| `server/workflow/batcher.ts` (new) + test | debounced assessor start |
| `server/workflow/runner.ts` + test | sending, delivering, assessing, answering asks, requests |
| `test/fake-claude/fake-claude.mjs`, `test/scenarios/wf-*.json`, `test/e2e-workflow.test.ts` | env substitution; a two-feature end-to-end flow |

---

### Task 1: Types, gates, labels and action parsing

**Files:**
- Modify: `shared/workflow.ts`, `server/store/settings.ts`, `server/workflow/actions.ts`, `server/gates/builtin.ts`, `web/src/featureLabels.ts`, `web/src/components/WorkflowSettings.tsx`, `web/src/components/feature/FeatureCard.tsx`
- Test: `shared/workflow.test.ts`, `server/store/settings.test.ts`, `server/workflow/actions.test.ts`, `web/src/featureLabels.test.ts`

**Interfaces:**
- Produces (in `shared/workflow.ts`):
  - `WorkflowRole` adds `'assessor'`; `SessionKind` adds `'assessor'`; `ROLE_OF.assessor = 'assessor'`.
  - `type AbsorbChangesGate = 'auto' | 'ask'`; `type TaskRequestsGate = 'auto' | 'ask'`; `WorkflowGates` adds `absorbChanges`, `taskRequests`; defaults `'auto'`, `'ask'`; `workflowGatesFor` handles both.
  - `NeedsYouReason` adds `'assessor_failed' | 'request_declined'`.
  - `type ProposedTask = { title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas: string[] }`.
  - `type MessageBody =`
    - `| { kind: 'approved'; taskId: string; taskTitle: string; summary: string; files: string[] }`
    - `| { kind: 'plan_changed'; added: string[]; removed: string[]; edited: string[]; specVersion?: number }` (task titles)
    - `| { kind: 'announce'; taskId?: string; summary: string }`
    - `| { kind: 'task_request'; requestId: string; fromTaskId: string; task: ProposedTask; why: string }`
    - `| { kind: 'overlap'; taskId: string; taskTitle: string; files: string[]; matches: string[] }`
  - `type StreamMessage = { id: number; at: string; from: { featureId: string; title: string; lane?: string }; trail: string[]; body: MessageBody }`. `trail`: the feature ids whose changes led to this message within one chain, sender last.
  - `type CallMade = { id: string; text: string; taskId?: string; messageIds: number[]; sessionId: string; at: string }`.
  - `type TaskPatch = { id: string } & Partial<Omit<TaskEdit, 'id'>>`.
  - `type Ask = TaskRequestAsk | EscalationAsk | ApplyCallsAsk | NewFeatureAsk`, each with `id: string; at: string`:
    - `TaskRequestAsk`: `kind: 'task_request'; messageId: number; requestId: string; from: { featureId: string; taskId: string; title: string }; task: ProposedTask; why: string; size?: 'small' | 'changes_plan'; sizeNote?: string`
    - `EscalationAsk`: `kind: 'escalation'; messageIds: number[]; senders: string[]; sessionId: string; reasoning: string; suggestion: string; edits: TaskPatch[]`
    - `ApplyCallsAsk`: `kind: 'apply_calls'; messageIds: number[]; sessionId: string; calls: { text: string; taskId?: string }[]; edits: TaskPatch[]; tellRunning?: string`
    - `NewFeatureAsk`: `kind: 'new_feature'; requestId: string; taskId: string; projectId: string; projectName: string; task: ProposedTask; why: string`
  - `type AssessorRun = { id: string; status: 'starting' | 'running' | 'failed'; sessionId?: string; messageIds: number[]; toolCalled: boolean; error?: string }`.
  - `type PendingRequest = { id: string; projectId: string; featureId?: string; targetTitle: string; title: string; state: 'pending' | 'declined'; note?: string }`.
  - `Task` adds `requested?: PendingRequest[]`, `parked?: true` (finish_task parks the task instead of reviewing it), `requestedBy?: { featureId: string; taskId: string; title: string }`.
  - `Feature` adds `asks?: Ask[]`, `calls?: CallMade[]`, `assessor?: AssessorRun`, `assessorSessionIds?: string[]`.
  - `FeatureView` adds `inbound: StreamMessage[]` (messages for this feature not yet delivered into a session).
  - `FeatureAction` adds `{ type: 'answer_ask'; askId: string; answer: 'accept' | 'decline'; note?: string; task?: ProposedTask }`.
  - `Attention.kind` adds `'ask'`, and `Attention` adds `askId?: string`. Order in `featureAttention`: `f.blocked` → `f.assessor?.status === 'failed'` (`{ kind: 'needs_you', reason: 'assessor_failed' }`) → plan review → task needs you → task review → first ask (`{ kind: 'ask', askId }`) → start ready → push.
- Produces (elsewhere):
  - `READ_ONLY_ROLES` adds `'assessor'`.
  - `parseFeatureAction` accepts `start_task` (`taskId`), `remove_dependency` (`taskId`, `ref`) and `answer_ask` (`askId`; `answer` `accept`|`decline`; optional `note` text; optional `task` object passed through for the runner to validate).
  - `REASON_LABEL.assessor_failed = 'assessment failed'`, `REASON_LABEL.request_declined = 'request declined'`.
  - `askTitle(f: FeatureView, ask: Ask): string` in `web/src/featureLabels.ts`: task_request → `` `Task requested by ${ask.from.title}` ``; escalation → `` `${ask.senders.join(', ')} changed something this relies on` ``; apply_calls → `` `${n} small change${n === 1 ? '' : 's'} to apply` `` (n = calls); new_feature → `` `No feature in ${ask.projectName} for a request` ``. `FeatureCard.kindLabel` uses it for `kind: 'ask'`.
  - `ABSORB_CHANGES_LABEL = { auto: 'Apply small changes on their own', ask: 'Ask me' }` and select labelled "When another feature's change affects this one"; `TASK_REQUESTS_LABEL = { auto: 'Add small, in-scope ones on their own', ask: 'Ask me' }` and select labelled "When another feature asks for a task". Both next to the `dependencyStart` select.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/workflow.test.ts
it('defaults the new gates and takes project overrides', () => {
  expect(DEFAULT_WORKFLOW_GATES).toMatchObject({ absorbChanges: 'auto', taskRequests: 'ask' })
  const s = { gates: DEFAULT_WORKFLOW_GATES, projects: { p1: { gates: { taskRequests: 'auto' as const } } } }
  expect(workflowGatesFor(s, 'p1').taskRequests).toBe('auto')
})
it('a failed assessor needs you; an ask comes after task review and before start ready', () => {
  // view with assessor { status: 'failed' } → { kind: 'needs_you', reason: 'assessor_failed' }
  // view with tasks [your_review], asks [a1] → task_review; tasks [blocked+ready], asks [a1] → { kind: 'ask', askId: 'a1' }
})
// server/workflow/actions.test.ts
it('parses start_task, remove_dependency and answer_ask', () => {
  expect(parseFeatureAction({ type: 'start_task', taskId: 't2' })).toEqual({ type: 'start_task', taskId: 't2' })
  expect(parseFeatureAction({ type: 'remove_dependency', taskId: 't2', ref: 'f/t1' })).toEqual({ type: 'remove_dependency', taskId: 't2', ref: 'f/t1' })
  expect(parseFeatureAction({ type: 'answer_ask', askId: 'a', answer: 'decline', note: 'no' })).toEqual({ type: 'answer_ask', askId: 'a', answer: 'decline', note: 'no' })
  expect(() => parseFeatureAction({ type: 'answer_ask', askId: 'a', answer: 'maybe' })).toThrow('answer must be accept or decline.')
})
// server/store/settings.test.ts
it('accepts absorbChanges and taskRequests auto/ask and rejects others', () => { /* '…absorbChanges must be auto or ask', '…taskRequests must be auto or ask' */ })
// web/src/featureLabels.test.ts
it('titles each ask kind', () => {
  expect(askTitle(view, { id: 'a', at: '', kind: 'task_request', messageId: 1, requestId: 'r', from: { featureId: 'f', taskId: 't1', title: 'BHCE' }, task, why: 'w' })).toBe('Task requested by BHCE')
  expect(askTitle(view, { id: 'a', at: '', kind: 'apply_calls', messageIds: [1], sessionId: 's', calls: [{ text: 'x' }, { text: 'y' }], edits: [] })).toBe('2 small changes to apply')
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run shared/workflow.test.ts server/store/settings.test.ts server/workflow/actions.test.ts web/src/featureLabels.test.ts`
Expected: FAIL (gates, parser cases and `askTitle` missing).

- [ ] **Step 3: Implement the types, the settings checks (following `dependencyStart`), the parser cases (`answer must be accept or decline.`), the labels and the two selects.** Fix every exhaustive `switch`/`Record` the new members break (`TOOL_OF` in `machine.ts` gets `assessor: 'report_assessment'`; `firstMessage` gets a temporary `case 'assessor': throw new Error('Task 6')`, which Task 6 replaces).

- [ ] **Step 4: Run the tests and the typecheck**

Run: `cd D:/projects/sennit && npx vitest run shared/ server/store/ server/workflow/actions.test.ts web/src/featureLabels.test.ts && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add shared/ server/ web/src/
git commit -m "feat(shared): message, ask and assessor types; absorbChanges and taskRequests gates; parse the dependency actions"
```

---

### Task 2: The message store

**Files:**
- Modify: `server/db/migrations.ts`
- Create: `server/workflow/messageStore.ts`, `server/workflow/messageStore.test.ts`
- Test: `server/db/migrations.test.ts`

**Interfaces:**
- Consumes: `StreamMessage`, `MessageBody` (Task 1).
- Produces:
  - `SCHEMA_V2`, appended to `MIGRATIONS`:

```sql
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, sender_feature TEXT NOT NULL, sender_lane TEXT,
  kind TEXT NOT NULL, doc TEXT NOT NULL
) STRICT;
CREATE TABLE message_recipients (
  message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  assess TEXT NOT NULL, assessment TEXT,
  delivered_session TEXT, delivered_task TEXT, delivered_at TEXT,
  PRIMARY KEY (message_id, feature_id)
) STRICT;
CREATE INDEX message_recipients_feature ON message_recipients (feature_id);
```

  `doc` holds `{ from, trail, body }`. Messages from a deleted feature stay; its recipient rows go with it. `assess` is `'none' | 'pending' | 'assessing' | 'done'`.
  - `class MessageStore { constructor(db: Db) }` with:
    - `add(m: Omit<StreamMessage, 'id'>, to: { featureId: string; assess: 'none' | 'pending' }[]): StreamMessage`, in one transaction; returns the message with its id.
    - `undelivered(featureId: string): StreamMessage[]`, by id.
    - `markDelivered(featureId: string, ids: number[], o: { sessionId: string; taskId?: string; at: string }): void`.
    - `deliveredTo(featureId: string, taskId: string): StreamMessage[]`.
    - `toAssess(featureId: string): StreamMessage[]`: `assess = 'pending'`.
    - `claim(featureId: string, ids: number[], assessmentId: string): void`: `'assessing'`, with `assessment`.
    - `finish(featureId: string, assessmentId: string): void`: `'done'`.
    - `release(featureId: string, assessmentId?: string): void`: `'assessing'` → `'pending'`, for that assessment or all of the feature's.
    - `get(ids: number[]): StreamMessage[]`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/db/migrations.test.ts
it('migrates a version 1 database to version 2 with a backup, keeping its rows', () => { /* v1 file with a feature row → migrate → to: 2, backup set, feature row still there, messages table exists */ })
// server/workflow/messageStore.test.ts (features rows inserted with writeFeatureRows)
it('adds a message for several features and reads it back undelivered', () => {
  const m = store.add({ at: 'T', from: { featureId: 'A', title: 'A' }, trail: ['A'], body: { kind: 'announce', summary: 'renamed' } }, [{ featureId: 'B', assess: 'pending' }, { featureId: 'C', assess: 'none' }])
  expect(store.undelivered('B')).toEqual([m])
  expect(store.toAssess('B').map((x) => x.id)).toEqual([m.id])
  expect(store.toAssess('C')).toEqual([])
})
it('delivery and assessment are independent', () => {
  // markDelivered('B', [id], { sessionId: 's1', taskId: 't2', at }) → undelivered('B') empty, toAssess('B') still has it, deliveredTo('B','t2') has it
  // claim → toAssess empty; release → back; claim + finish → toAssess empty after release too
})
it("a feature's recipient rows go with it; the message stays for others", () => { /* delete feature B row → undelivered('C') still has it */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/db/migrations.test.ts server/workflow/messageStore.test.ts`
Expected: FAIL (module missing; `MIGRATIONS.length` is 1).

- [ ] **Step 3: Implement `SCHEMA_V2` and `MessageStore` as in Interfaces.** Update any existing test that pins the schema version to 1.

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/db/ server/workflow/messageStore.test.ts server/workflow/store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/db/ server/workflow/messageStore.ts server/workflow/messageStore.test.ts
git commit -m "feat(store): the message stream tables and MessageStore"
```

---

### Task 3: Pure routing, matching and placement

**Files:**
- Create: `server/workflow/stream.ts`, `server/workflow/stream.test.ts`
- Modify: `server/workflow/deps.ts`, `server/workflow/tasks.ts`
- Test: `server/workflow/deps.test.ts`, `server/workflow/tasks.test.ts`

**Interfaces:**
- Consumes: `World`, `dependentsOf`, `checkExternal` (plan 1); Task 1 types.
- Produces in `stream.ts`:
  - `assessFor(r: WorldFeature, kind: MessageBody['kind'], trail: string[]): 'none' | 'pending'`. Returns `'none'` when `r.feature.id` is in `trail`. Otherwise: `task_request` → `'pending'` when the phase is `plan_review`, `preparing`, `running` or `done`. `plan_changed`, `announce`, `overlap` → `'pending'` when the phase is `running` and some task is neither approved nor skipped. Everything else (`approved` included) → `'none'`.
  - `recipientsOf(world: World, senderId: string, body: MessageBody, trail: string[]): { featureId: string; assess: 'none' | 'pending' }[]`. For `approved`, `plan_changed` and `announce`, these are the features `dependentsOf(world, senderId)` names, distinct, each with `assessFor`. For other kinds the list is empty (the runner addresses `task_request` and `overlap` itself).
  - `areaMatches(area: string, file: string, platform?: NodeJS.Platform): boolean`. Tokens are the area's whitespace/comma-separated words containing `/` or `.`, with backticks, quotes and a trailing `:<line>` or `/` stripped. A token matches a file when they are equal, when the file starts with `token + '/'`, or, for a token with no `/`, when the file's basename equals it. `*` in a token matches any run of characters except `/`. Slashes are normalised to `/`; on Windows the comparison is case-insensitive.
  - `overlapsFor(world: World, senderId: string, files: string[], o: { sameRepo(a: string, b: string): boolean; changed: Map<string, string[]>; skip: Set<string> }): { featureId: string; files: string[]; matches: string[] }[]`. It looks at every feature other than the sender that is not done, not in `o.skip` (the `approved` message's recipients) and `o.sameRepo(senderId, id)`. `matches` lines: `` `task ${n} "${title}" plans ${area}` `` for an open task area matching a file, and `` `already changed ${file}` `` for a file in `o.changed.get(id)`. `files` holds the sender's files that matched anything. Features with no match are left out.
  - `planDiff(before: Task[], after: Task[]): { added: string[]; removed: string[]; edited: string[] }` (titles). "Edited" means the same id with a different title, now, want, doneWhen, testFirst, areas or dependsOn; status changes don't count.
  - `trailOf(messages: StreamMessage[]): string[]`: the union of their trails, in first-seen order.
  - `messageLine(m: StreamMessage): string`, the one-line rendering used in first messages:
    - approved: `` `${from} approved task "${taskTitle}": ${summary} (files: ${files.join(', ') || 'none'})` ``
    - plan_changed: `` `${from} changed its plan:` `` followed by `` ` added "${a}"` `` / `` ` removed "${r}"` `` / `` ` edited "${e}"` `` parts joined by `;`, or `` `${from} saved spec version ${v}.` ``
    - announce: `` `${from}: ${summary}` ``
    - task_request: `` `${from} requests a task, "${task.title}": ${why}` ``
    - overlap: `` `${from} approved "${taskTitle}", which changed files your work touches: ${files.join(', ')} (${matches.join('; ')})` ``
- Produces in `deps.ts`: `placeRequested(world: World, featureId: string, current: Task[], fresh: Task, requesterTitle: string): { tasks: Task[]; position: number; reason?: string } | { error: string }`. Positions are tried from the end backwards, but never before the leading locked and needs-you tasks (the rule `editTasks` enforces). Each candidate list is renumbered and checked with `checkExternal(world, featureId, candidate, current)`; the first candidate with no errors wins. When it isn't the last position: `` reason = `Goes before task ${n} "${title}": at the end it would wait on ${requesterTitle} while ${requesterTitle} waits on it.` `` None works → `{ error: "Sennit can't place this task anywhere without a deadlock." }`.
- Produces in `tasks.ts`: `patchTasks(current: Task[], patches: TaskPatch[]): { ok: true; edits: TaskEdit[] } | { ok: false; errors: string[] }`. It returns the whole list as edits (ids kept), with each patch's fields overlaid. An unknown id → `` `There is no task ${id}.` ``. A task that is not `waiting` or `blocked` → `` `Task "${title}" has started; this suggestion is out of date.` ``.

- [ ] **Step 1: Write the failing tests**

```ts
// stream.test.ts
it('routes approved work to dependents, assessing only running features with open tasks', () => {
  const w = world(feat('A', [task({ id: 't1' })]), feat('B', [task({ id: 't1', dependsOn: ['A/t1'] })], { phase: 'running' }), feat('C', [task({ dependsOn: ['A/t1'] })], { phase: 'plan_review' }))
  expect(recipientsOf(w, 'A', { kind: 'announce', summary: 's' }, ['A'])).toEqual([{ featureId: 'B', assess: 'pending' }, { featureId: 'C', assess: 'none' }])
  expect(recipientsOf(w, 'A', approvedBody, ['A'])).toEqual([{ featureId: 'B', assess: 'none' }, { featureId: 'C', assess: 'none' }])
})
it('never assesses a feature already in the trail (Review Focus 2)', () => {
  expect(assessFor(w.get('B')!, 'plan_changed', ['B', 'A'])).toBe('none')
})
it('matches areas to files loosely, and case-insensitively on Windows', () => {
  expect(areaMatches('server/api (the routes)', 'server/api/routes.ts')).toBe(true)
  expect(areaMatches('`go.mod`', 'go.mod')).toBe(true)
  expect(areaMatches('web/src/*.tsx', 'web/src/App.tsx')).toBe(true)
  expect(areaMatches('web/src/*.tsx', 'web/src/a/App.tsx')).toBe(false)
  expect(areaMatches('Server\\API', 'server/api/x.ts', 'win32')).toBe(true)
  expect(areaMatches('Server/API', 'server/api/x.ts', 'linux')).toBe(false)
  expect(areaMatches('the login flow', 'login.ts')).toBe(false)
})
it('finds overlaps in the same repo only, skipping done features and the approved message recipients', () => { /* … matches lines as specified */ })
it('diffs plans by text, not status', () => { /* status change → all empty; title change → edited; new id → added */ })
it('renders each message kind on one line', () => { /* exact strings above */ })
// deps.test.ts
it('places a requested task last, or before the first task that would deadlock', () => {
  // Target T: t1 waiting, t2 waiting with dependsOn ['R/t2']; requester R: t1 implementing, t2 waiting.
  // R/t1 will depend on the new task. Fresh task last → T.new after T.t2, which waits on R.t2, which waits on R.t1 (order), which waits on T.new: deadlock.
  // → position 2 (before t2), reason 'Goes before task 2 "…": at the end it would wait on R while R waits on it.'
})
// tasks.test.ts
it('patches waiting tasks and refuses started ones', () => {
  expect(patchTasks([task({ id: 't1', status: 'implementing', title: 'A' })], [{ id: 't1', now: 'x' }])).toEqual({ ok: false, errors: ['Task "A" has started; this suggestion is out of date.'] })
})
```

(Note: in the deadlock test, R/t1 depending on T.new is part of the world the runner builds before calling `placeRequested`. The test adds that ref to R's task in the world.)

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/stream.test.ts server/workflow/deps.test.ts server/workflow/tasks.test.ts`
Expected: FAIL (module and functions missing).

- [ ] **Step 3: Implement as in Interfaces.** `sameText` in `tasks.ts` is exported and reused by `planDiff`.

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/stream.test.ts server/workflow/deps.test.ts server/workflow/tasks.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/stream.ts server/workflow/stream.test.ts server/workflow/deps.ts server/workflow/deps.test.ts server/workflow/tasks.ts server/workflow/tasks.test.ts
git commit -m "feat(workflow): message routing, area matching, plan diffs and requested-task placement"
```

---

### Task 4: The new tools

**Files:**
- Modify: `server/workflow/tools.ts`
- Test: `server/workflow/tools.test.ts`

**Interfaces:**
- Consumes: `ProposedTask`, `TaskPatch` (Task 1).
- Produces:
  - `ROLE_TOOLS`: implementer `['finish_task', 'register_link', 'announce', 'request_task']`; assessor `['report_assessment', 'list_features', 'read_feature', 'request_task']`.
  - `type AssessmentReport = { result: 'absorbed' | 'escalate'; calls: { text: string; taskId?: string }[]; taskEdits: TaskPatch[]; reasoning: string; suggestion?: string; tellRunning?: string; requests: { messageId: number; size: 'small' | 'changes_plan'; note: string }[] }`.
  - `ToolCall` adds `{ tool: 'announce'; summary: string }`, `{ tool: 'request_task'; featureId?: string; projectId?: string; task: ProposedTask; why: string; forTaskId?: string }`, `{ tool: 'report_assessment'; report: AssessmentReport }`.
  - Validation (errors back to Claude):
    - announce: `summary` non-blank, at most `MAX_SUMMARY_CHARS`.
    - request_task: exactly one of `featureId`/`projectId` (`'Name the feature with featureId, or a project with no feature for this work with projectId; not both.'`). `task` needs non-blank `title` (≤ 200 characters), `now`, `want` and `doneWhen` (each ≤ 4000); `testFirst` optional; `areas` a string list. `why` must be non-blank. `forTaskId` is optional here; the runner checks it against the caller's role.
    - report_assessment: `result` is `absorbed` or `escalate`. `calls` items are `{ text, taskId? }`, with `text` non-blank, one line, at most 300 characters. `taskEdits` items have an `id` and only TaskEdit fields. `absorbed` with edits needs at least one call (`'Say in calls what each edit changes and why it is small.'`). `escalate` needs non-blank `reasoning` and `suggestion`. `requests` items are `{ messageId: integer, size: 'small' | 'changes_plan', note: non-blank }`. Missing lists read as empty.
  - Descriptions:
    - announce: "Tell the features that depend on this one about a change they may care about that isn't obvious from the files (a rename, a changed behaviour, a new requirement on callers). Sennit routes it. One or two sentences."
    - request_task: "Ask another feature for a task it never planned that your work needs. Name the feature (featureId, from your first message or list_features) or, when no feature covers it, the project (projectId). The person decides; your task waits until the requested task is approved."
    - report_assessment: "Report how this feature should handle the messages. absorbed: small calls you made, with any edits to waiting tasks. escalate: the person decides, with your reasoning and suggestion. Size each task request. Call once, last."

- [ ] **Step 1: Write the failing tests**

```ts
it('gives implementers announce and request_task, and assessors their tools', () => {
  expect(allowedToolsFor('implementer')).toEqual(['mcp__sennit__finish_task', 'mcp__sennit__register_link', 'mcp__sennit__announce', 'mcp__sennit__request_task'])
  expect(allowedToolsFor('assessor')).toEqual(['mcp__sennit__report_assessment', 'mcp__sennit__list_features', 'mcp__sennit__read_feature', 'mcp__sennit__request_task'])
})
it('validates request_task', () => {
  expect(parseToolCall('implementer', 'request_task', { featureId: 'f', projectId: 'p', task, why: 'w' })).toMatchObject({ ok: false })
  expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task: { ...task, want: '' }, why: 'w' })).toMatchObject({ ok: false })
  expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task, why: 'w' })).toMatchObject({ ok: true, call: { tool: 'request_task', featureId: 'f' } })
})
it('validates report_assessment', () => {
  expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', taskEdits: [{ id: 't2', now: 'x' }] })).toEqual({ ok: false, error: 'Say in calls what each edit changes and why it is small.' })
  expect(parseToolCall('assessor', 'report_assessment', { result: 'escalate', reasoning: 'r' })).toMatchObject({ ok: false })
  expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', calls: [{ text: 'used the new name', taskId: 't2' }], requests: [{ messageId: 3, size: 'small', note: 'n' }] }))
    .toMatchObject({ ok: true, call: { report: { result: 'absorbed', taskEdits: [], requests: [{ messageId: 3 }] } } })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/tools.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as in Interfaces.** Reuse `text()`; one `proposedTask(raw)` helper shared with Task 9's `answer_ask` task validation (export it).

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/tools.ts server/workflow/tools.test.ts
git commit -m "feat(workflow): announce, request_task and report_assessment tools"
```

---

### Task 5: The machine: assessor runs, asks, calls and requests

**Files:**
- Modify: `server/workflow/machine.ts`
- Test: `server/workflow/machine.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 4 types.
- Produces:
  - `MachineEvent` adds:
    - `{ type: 'assess_due'; assessmentId: string; messageIds: number[] }`
    - `{ type: 'assessor_started'; assessmentId: string; sessionId: string }`
    - `{ type: 'assessor_failed'; assessmentId: string; error: string }` (the create failed)
    - `{ type: 'assessment_reported'; sessionId: string; report: AssessmentReport; senders: string[]; tasks?: Task[]; seq?: number }` (`tasks`: the runner's validated result of the edits)
    - `{ type: 'task_requested'; sessionId: string; taskId: string; request: PendingRequest; ask?: NewFeatureAsk }`
    - `{ type: 'request_received'; ask: TaskRequestAsk }`
    - `{ type: 'request_answered'; requestId: string; accepted: true; ref: string } | { type: 'request_answered'; requestId: string; accepted: false; note: string }`
    - `{ type: 'request_target_created'; requestId: string; featureId: string }`
    - `{ type: 'ask_answered'; askId: string; accept: boolean; tasks?: Task[]; seq?: number }`
    - `{ type: 'asks_withdrawn'; askIds: string[] }`
  - `Effect` adds `{ kind: 'start_assessor' }`; `send` adds `mode?: 'next' | 'later'`.
  - `MachineAction` excludes `answer_ask` as it excludes `set_tasks` (the runner handles it).
  - Texts: `` REQUESTED_REPLY = (target: string) => `Sennit sent the request to ${target}. Commit what you have, then call mcp__sennit__finish_task with a summary of what is done and that the task waits on the request. Sennit resumes this task in a new session once the requested task is approved.` ``; `PARKED_REPLY = 'Sennit has your work so far. This task resumes in a new session once the requested task is approved. Stop here.'`; `ASSESSED_REPLY = 'Assessment recorded. Stop here.'`; `ASSESSOR_STOPPED = 'Claude stopped without reporting its assessment'`; `` TELL_RUNNING = (text: string) => `News from other features, from Sennit: ${text}` ``.

Behaviour (each with its test):

- `assess_due`: ignored when `feature.assessor` is set or `messageIds` is empty. Otherwise it sets `assessor = { id, status: 'starting', messageIds, toolCalled: false }` and emits the effect `start_assessor`. It runs whatever the phase, paused included.
- `assessor_started` for the current id: `sessionId` set, `status: 'running'`, id appended to `assessorSessionIds`. `assessor_failed`, or `session_failed`/`turn_ended` for the assessor's session with `toolCalled` false: `status: 'failed'`, `error` (`ASSESSOR_STOPPED` for a turn end). The feature's `live` session is untouched.
- `assessment_reported` from the assessor's session (else reply `NOT_LIVE`): it clears `assessor` and replies `ASSESSED_REPLY`. Then:
  - each `report.requests` entry sets `size` and `sizeNote` on the `task_request` ask with that `messageId`;
  - `absorbed` with gate `absorbChanges: 'auto'`: `tasks`/`seq` are applied when given; each call goes to `feature.calls` as a `CallMade` with a fresh id (`crypto.randomUUID()` is fine in the machine; tests match with `expect.any(String)`), plus `messageIds` and `sessionId`. With `tellRunning`, and a live implementer or fixer session that has not called its tool, the effect is `{ kind: 'send', sessionId, text: TELL_RUNNING(tellRunning), mode: 'later' }`;
  - `absorbed` with gate `ask`, when there are calls or edits: an `ApplyCallsAsk` is added instead;
  - `escalate`: an `EscalationAsk` is added (with `senders`), whatever the gate;
  - once tasks change in `running`: `recheck(['blocked', 'waiting'])`.
- `task_requested`:
  - From the live implementer or fixer session (`liveTaskFor`): the request is pushed onto the live task's `requested`, the task gets `parked = true`, and the reply is `REQUESTED_REPLY(request.targetTitle)`.
  - From the assessor session: `taskId` must be `waiting` or `blocked` (else reply error `` `Task ${taskId} has started; request only for a waiting task.` ``). The request is pushed, with no parking, and the reply is `` `Sennit sent the request to ${request.targetTitle}.` ``.
  - `ask` (a new feature request) is pushed onto `asks`. Any other session → `NOT_LIVE`.
- `finish_task` on a task with `parked`: the leak check comes first, as today. Then a dirty tree gets the `DIRTY` follow-up as today, but no commit is not an error. The task goes to `blocked`, `live` ends, the reply is `PARKED_REPLY`, and then `next`. `externalState` treats a `pending` entry in `requested` as waiting, and a `declined` one as nothing. `parked` is cleared when the resumed implementer begins (in `next` and `onLinked`).
- `request_received`: the ask is pushed.
- `request_answered` accepted: the entry leaves `requested`, `ref` joins `dependsOn`, then `recheck(['blocked', 'waiting'])`.
- `request_answered` declined: the entry gets `state: 'declined'` and `note`. When the task is `blocked` or `waiting` and has no live session, it goes to `needs_you` with `{ reason: 'request_declined', detail: `${targetTitle} declined "${title}": ${note}`, retry: 'link' }`. On Retry (`link`), `parked` is cleared and the task runs again with the declined entries kept for its message.
- `request_target_created`: the pending request gets `featureId`.
- `ask_answered`: an unknown `askId` is refused with `'That card is no longer open.'`. The ask is removed in every case. On accept:
  - `tasks`/`seq` are applied when given;
  - for `apply_calls`, its calls are recorded and `tellRunning` is sent as above;
  - for `new_feature`, nothing more happens here (the runner follows with `request_target_created`);
  - a `done` feature whose tasks grew goes back to `running` and runs `next` (unless paused); a running one runs `recheck(['blocked', 'waiting'])`.

  Declining a `new_feature` ask acts as `request_answered` declined with the note `'No new feature was started for it.'`.
- `asks_withdrawn`: those asks are removed.
- `retry` without `taskId` and `assessor.status === 'failed'`: checked before the phase checks. Status `'starting'`, `toolCalled: false`, `error` cleared, effect `start_assessor`.
- `restarted`: an assessor that is `starting` or `running` is cleared (the runner releases its messages). A `failed` one is kept.
- The `send` effect `mode` defaults to `'next'` where it is unset (today's sends are unchanged).

- [ ] **Step 1: Write the failing tests** (one `it` per behaviour; the key ones in full):

```ts
it('starts one assessor at a time, beside the live session', () => {
  const s = running('s1')
  const a = step(s, { type: 'assess_due', assessmentId: 'a1', messageIds: [1, 2] }, ctx())
  expect(a.effects).toEqual([{ kind: 'start_assessor' }])
  expect(a.state.feature.live?.sessionId).toBe('s1')
  expect(step(a.state, { type: 'assess_due', assessmentId: 'a2', messageIds: [3] }, ctx()).state.feature.assessor?.id).toBe('a1')
})
it('applies an absorbed report under auto, records calls and tells the running session at its turn end', () => {
  const s = withAssessor(running('s1'), 'as1')
  const edited = [...s.tasks.map((t) => (t.id === 't2' ? { ...t, now: 'uses Execute' } : t))]
  const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: ['DAWGS'], tasks: edited, seq: 2,
    report: { result: 'absorbed', calls: [{ text: 'DAWGS renamed Query.Run; used Execute', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'uses Execute' }], reasoning: '', tellRunning: 'Query.Run is now Query.Execute', requests: [] } }, ctx())
  expect(r.reply).toEqual({ ok: true, text: ASSESSED_REPLY })
  expect(r.state.tasks.find((t) => t.id === 't2')?.now).toBe('uses Execute')
  expect(r.state.feature.calls).toEqual([expect.objectContaining({ text: 'DAWGS renamed Query.Run; used Execute', taskId: 't2', messageIds: [1], sessionId: 'as1' })])
  expect(r.effects).toEqual([{ kind: 'send', sessionId: 's1', text: TELL_RUNNING('Query.Run is now Query.Execute'), mode: 'later' }])
})
it('under absorbChanges ask, an absorbed report becomes a card', () => { /* asks[0].kind 'apply_calls', tasks unchanged, no send */ })
it('an escalation is always a card', () => { /* gate auto → asks[0].kind 'escalation' with senders */ })
it('a session that requests a task parks on finish and resumes once the request is accepted and approved', () => {
  // implementer s1 on t1: task_requested → reply REQUESTED_REPLY('DAWGS'), t1.parked
  // task_finished with head unchanged, clean → reply PARKED_REPLY, t1 blocked, live undefined, no reviewer
  // request_answered accepted ref 'D/t9' → t1.dependsOn includes 'D/t9', still blocked (deps waiting)
  // dependencies_changed with deps { 'D/t9': met } → link effect; upstream_linked ok → implementer begins, parked cleared, startCommit unchanged
})
it('a declined request needs you; Retry runs the task again', () => { /* needsYou request_declined detail 'DAWGS declined "Add option": out of scope', retry link → implementer */ })
it('an assessor that stops without reporting fails; Retry starts it again', () => { /* turn_ended for assessor session → status failed, error ASSESSOR_STOPPED; act retry → start_assessor */ })
it('a restart clears a running assessor but keeps a failed one (Review Focus 3)', () => { /* … */ })
it('accepting a requested task on a done feature reopens it', () => {
  const s = state({ phase: 'done', asks: [reqAsk('k1')] }, [task({ id: 't1', status: 'approved' })])
  const r = step(s, { type: 'ask_answered', askId: 'k1', accept: true, tasks: [...s.tasks, task({ id: 't2', order: 2 })], seq: 2 }, ctx({ head: 'h1' }))
  expect(r.state.feature.phase).toBe('running')
  expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't2' }])
  expect(r.state.feature.asks).toEqual([])
})
it('refuses an answer to a card that is gone', () => { /* error "That card is no longer open." */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/machine.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement the behaviour above in `machine.ts`.** The assessor checks in `onTurnEnded` and `onSessionFailed` come before the existing `live` checks and return when they match.

- [ ] **Step 4: Run the machine tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/machine.test.ts`
Expected: PASS, including every existing case.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/machine.ts server/workflow/machine.test.ts
git commit -m "feat(workflow): assessor runs, asks, calls made and parked task requests in the machine"
```

---

### Task 6: First messages and briefs

**Files:**
- Modify: `server/workflow/messages.ts`, `server/workflow/prompts/planning.md`, `server/workflow/prompts/implementer.md`
- Create: `server/workflow/prompts/assessor.md`
- Test: `server/workflow/messages.test.ts`

**Interfaces:**
- Consumes: `messageLine`, `StreamMessage` (Tasks 1, 3).
- Produces, on `MessageInput`:
  - `fromOthers?: StreamMessage[]`: planner, implementer and fixer get a `## From other features` section, one `- ${messageLine(m)}` per message. For the planner, when any message is a `task_request`, the section ends with: "Requested tasks join this feature only if the person accepts them; Sennit adds them. Don't plan them yourself; plan around them." The reviewer gets the same section under the heading `## What the implementer was told by other features`.
  - `repoWork?: { title: string; phase: string; areas: string[]; changedFiles: string[] }[]`: the planner gets a `## Other work in this repo` section, one block per feature: `` `- ${title} (${phase}). Plans: ${areas.join('; ') || 'nothing listed'}. Changed so far: ${changedFiles.join(', ') || 'nothing'}.` ``
  - Implementer: when `task.summary` is set, a `## Picking up` section ("You or an earlier session already worked on this task. Its summary:" plus the summary). Declined requests (`task.requested` with `state: 'declined'`) are added as lines: `` `${targetTitle} declined "${title}": ${note}. Carry on without it, or say why you can't.` ``
  - `assess?: { tasks: Task[]; messages: (StreamMessage & { diff?: { command: string; text: string } })[]; running?: Task }`: `firstMessage('assessor', input)` is:

```
# Assess messages for: <feature title>
## This feature
<phase>. Tasks, in order:
- task <n> [<status>] <title> (id <id>). Want: <want>. Areas: <areas>. Summary: <summary or —>
## Spec
<spec, or "(no spec saved)">
## Messages
### <i>. <kind> from <sender> (message <id>)
<the body: messageLine, plus for a task_request every ProposedTask field and why, plus for approved/overlap the diff via diffBody when given>
## Running now            ← only when `running` is set
Task <n> "<title>" is running in a session. If it must hear about a message before it finishes, put what to tell it in tellRunning.
Call mcp__sennit__report_assessment when done.
```

- `assessor.md` (new brief, same frame as `reviewer.md`: Where you are, Your tool, the Skill/override paragraph, do not change files). Its sections and rules:
  - **The job**: sort the messages, don't code. For each message decide whether it affects this feature's work that isn't approved yet.
  - **The sorting rule**: absorb when the change is low-cost and doesn't change what gets built (a rename to follow, a waiting task's `now` to update, a file to also touch). Escalate when it changes what gets built, conflicts with the spec, or you are unsure. **When unsure, escalate.** It gives three examples of each, including "DAWGS renamed `Query.Run` to `Query.Execute`: absorb, edit the waiting task's `now`" and "DAWGS dropped the option this feature's task 2 needs: escalate".
  - **Calls**: one line each, saying what changed and why it's small, naming the task (`taskId`) it concerns.
  - **Edits**: only to waiting or blocked tasks, by id, with only the fields that change.
  - **Task requests**: size each one, `small` (fits this feature's spec, about a task's worth) or `changes_plan` (say what it changes). Never accept or plan it; the person or Sennit does.
  - **tellRunning**: only when the running task would build the wrong thing without hearing it now.
  - **request_task**: when this feature needs something another feature never planned, name the waiting task that needs it in `forTaskId`.
  - **Reading other features**: `list_features` and `read_feature`, read-only.
- `planning.md`, a new section `## Other work in this repo`: when the first message lists other features that plan or changed the same files, sort each overlap. Add a dependency so your task runs after theirs, adjust your plan to stay clear, or live with it. Mention the overlaps you decided to live with in your reply after saving. Requested tasks come in "From other features" and are not yours to plan.
- `implementer.md`, a new section `## Other features`: read "From other features" before starting. Call `mcp__sennit__announce` for a change dependents can't see from the files. Call `mcp__sennit__request_task` only when the task truly can't be done without another feature's work; then commit what you have and call `finish_task` as the tool result says.

- [ ] **Step 1: Write the failing tests**

```ts
it('planners see messages and other work in the repo', () => {
  const m = firstMessage('planning', { feature, spec: 'S', fromOthers: [msg({ kind: 'task_request', … })], repoWork: [{ title: 'Auth', phase: 'running', areas: ['server/auth'], changedFiles: ['server/auth/a.ts'] }] })
  expect(m).toContain('## From other features')
  expect(m).toContain("Don't plan them yourself")
  expect(m).toContain('- Auth (running). Plans: server/auth. Changed so far: server/auth/a.ts.')
})
it('an implementer picking up a parked task sees its summary and declined requests', () => { /* '## Picking up', 'DAWGS declined "Add option": out of scope. Carry on without it' */ })
it('the assessor gets its feature, the messages and the running task', () => {
  const m = firstMessage('assessor', { feature, spec: 'S', assess: { tasks, messages: [approvedMsg], running: tasks[0] } })
  expect(m).toMatch(/^# Assess messages for: /)
  expect(m).toContain('### 1. approved from DAWGS (message 7)')
  expect(m).toContain('## Running now')
  expect(m).toContain('mcp__sennit__report_assessment')
})
it('reviewers see what the implementer was told', () => { /* heading '## What the implementer was told by other features' */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/messages.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the sections and write the briefs.** Check the build copies `assessor.md` (`scripts/copy-prompts.ts` copies the folder; if it lists files, add it).

- [ ] **Step 4: Run the tests**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/messages.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/messages.ts server/workflow/messages.test.ts server/workflow/prompts/ scripts/
git commit -m "feat(workflow): From other features, Other work in this repo and the assessor's brief"
```

---

### Task 7: The runner sends and delivers messages

**Files:**
- Modify: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces (private unless noted):
  - `MessageStore` built from `deps.db` in the constructor.
  - `ownChangedFiles(e: Entry): Promise<string[]>`: the union of `git.changedFiles(clone.sessionCwd, t.startCommit, t.endCommit)` over approved tasks (empty without a clone). It is cached on the entry by the joined end commits, so stacked upstream files never count. `read_feature`'s `changedFiles` uses it (follow-up ticket item).
  - `repoOf(projectId: string): Promise<{ gitRoot: string; url?: string } | undefined>`, which caches `remoteUrl` per project.
  - `send(from: Entry, body: MessageBody, trail: string[], to?: { featureId: string; assess: 'none' | 'pending' }[]): StreamMessage | undefined`. The message's trail is `[...trail without from's id, from's id]`. It goes to `to`, or else to `recipientsOf(world, from.id, body, fullTrail)`. With no recipients nothing is written. Each recipient's view is broadcast. For each recipient with `assess: 'pending'`, `this.assessSoon(featureId)` is called; Task 8 defines it, and here it is a no-op stub.
  - `afterChange(e: Entry, before: { feature: Feature; tasks: Task[] }, trail: string[]): Promise<void>`, called after every saved change (in `apply`, `setTasks` and later `answerAsk`):
    - each task newly `approved` sends `approved` (files from its own `startCommit..endCommit`). Then it runs `overlapsFor(world, id, files, { sameRepo, changed, skip })`, where `changed` holds each candidate's `ownChangedFiles` and `skip` the approved message's recipients, and sends each overlap as `overlap` to that one feature, with `assessFor`;
    - `planDiff(before.tasks, e.tasks)` non-empty, with the phase `preparing`, `running` or `done` or with dependents, sends `plan_changed`;
    - `specVersion` going up while the feature has dependents sends `plan_changed` with `specVersion`.
  - `apply(e, event, o?: { trail?: string[] })` passes `o.trail ?? []` to `afterChange`.
  - Delivery in `startSession`: for kinds `planning`, `implementer` and `fixer`, `fromOthers = messages.undelivered(id)`; after the session is created, `markDelivered` with its id and task. For `reviewer`, `fromOthers = messages.deliveredTo(id, taskId)`. For `planning`, `repoWork` holds the other live, not-done features in the same repo, with their open tasks' `areas` and `ownChangedFiles`.
  - `view()` adds `inbound: this.messages.undelivered(id)`.
  - `announce` in `toolJob`: only from the live implementer or fixer session (else `NOT_LIVE`). It calls `send(e, { kind: 'announce', taskId, summary }, [])` and replies `` `Sent to ${n} feature(s).` ``, or `'No other feature depends on this one; nothing was sent.'`
  - Test fake: `FakeSessions.send` records the mode: `sent: [id, text, mode][]` (update the existing assertions).

- [ ] **Step 1: Write the failing tests**

```ts
it('an approved task sends its own files to dependents, which see them in their next session', async () => {
  // Up (p1) and Down (p2), Down's t1 depends on Up/t1, Down blocked. Up's task approved (taskReview off).
  // → view(down).inbound has one 'approved' message with files ['a.txt']; after Down's implementer starts, its prompt
  //   contains '## From other features' and 'approved task "Task a"'; view(down).inbound is then empty
})
it('a same-repo feature planning the same files gets an overlap message', async () => {
  // A and B both in p1, no dependency; B running with a waiting task whose areas are ['a.txt']; A's task approved committing a.txt
  // → B's inbound has kind 'overlap' with files ['a.txt'] and matches ['task 1 "Task b" plans a.txt']
})
it('a feature in another repo hears nothing about overlaps', async () => { /* same as above, B in p2 → B's inbound empty */ })
it('editing a running feature’s tasks tells its dependents', async () => { /* set_tasks changes a waiting task's want → dependent's inbound has plan_changed with edited ['…'] */ })
it('announce reaches dependents only from the live implementer', async () => { /* reply 'Sent to 1 feature(s).'; from another session → NOT_LIVE */ })
it('read_feature lists only the feature’s own changed files, not stacked upstream ones', async () => { /* plan 1's stack test setup; read_feature(down).changedFiles excludes up's file */ })
it('the planner sees other work in the same repo', async () => { /* B planning in p1 while A (p1) running with areas → planner prompt contains '## Other work in this repo' */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/runner.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement as in Interfaces.** `afterChange` runs inside the job after the save; git reads that fail are logged and the message goes out with `files: []`.

- [ ] **Step 4: Run the runner tests and the suite**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/ && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/runner.ts server/workflow/runner.test.ts
git commit -m "feat(workflow): features send approved work, plan changes, announcements and overlap warnings"
```

---

### Task 8: The runner runs assessors and answers their cards

**Files:**
- Create: `server/workflow/batcher.ts`, `server/workflow/batcher.test.ts`
- Modify: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces:
  - `class Batcher { constructor(o: { quietMs: number; maxWaitMs: number; fire(key: string): void }); poke(key: string): void; cancel(key: string): void; cancelAll(): void }`. `poke` (re)arms a timer for `min(quietMs, maxWaitMs − time since the batch's first poke)`. It fires once and then forgets the key.
  - `RunnerDeps` adds `assessQuietMs?: number` and `assessMaxWaitMs?: number` (defaults `ASSESS_QUIET_MS = 30_000`, `ASSESS_MAX_WAIT_MS = 120_000`, exported).
  - `assessSoon(featureId)` → `batcher.poke(featureId)`. On fire, a job on the feature applies `{ type: 'assess_due', assessmentId: randomUUID(), messageIds: messages.toAssess(id).map((m) => m.id) }`. When the result's `assessor.id` is that id, `messages.claim` runs.
  - The `start_assessor` effect, `startAssessor(e)`: cwd is `clone.sessionCwd`, or the project path without a clone. The prompt is `firstMessage('assessor', …)`, with each `approved`/`overlap` message's diff read from the sender's clone (`startCommit..endCommit` of that task; command `` `git -C "${upClone.sessionCwd}" diff ${a}..${b}` ``; left out if the sender is gone). `running` is the live implementer/fixer task. The session is created with workflow `{ featureId, role: 'assessor', kind: 'assessor' }` and title `` `${title} · assessor` ``, then `assessor_started` or `assessor_failed` is posted. It is tracked like `startSession`.
  - `report_assessment` in `toolJob`:
    - only from `feature.assessor.sessionId` (else `NOT_LIVE`);
    - each `requests[].messageId` must be a `task_request` in the batch (else the tool error `` `Message ${id} is not a task request in this batch.` ``);
    - edits go through `patchTasks` → `editTasks` (seq) → `checkExternal`, and errors go back as `` `Sennit could not apply these edits:\n- …` ``;
    - it then runs `apply(e, { type: 'assessment_reported', … tasks, seq, senders }, { trail: trailOf(batch) })`, where `senders` are the batch's distinct sender titles;
    - next, `messages.finish(id, assessmentId)`, and when `toAssess` is non-empty, `assessSoon` again;
    - last, the auto-accept of task requests (Task 9 adds it; leave a hook).
  - After an `assessor_failed` or a failed assessor session, the messages stay claimed; a Retry assesses them again.
  - `answerAsk(e, action)` for `escalation` and `apply_calls`: accept runs `patchTasks` → `editTasks` → `checkExternal`. Any error throws (refused; the card stays), with patch errors as given (Review Focus 4). Otherwise it applies `ask_answered` with `tasks`/`seq` and `trail: trailOf(messages.get(ask.messageIds))`. Decline applies `ask_answered` with `accept: false`. `act` routes `answer_ask` to `answerAsk` inside the queue, like `set_tasks`.
  - Restart: `load` calls `messages.release(id)` for every feature after its `restarted` (no assessor is running then). Nothing is scheduled.
  - `resume`: after the action applies, when `messages.toAssess(id)` is non-empty, `assessSoon(id)`.
  - `remove` and `shutdown` cancel the feature's batch (`batcher.cancel` / `cancelAll`). `sessionIdsOf` includes `assessorSessionIds`.
  - `launchFor` works for the assessor role unchanged (`toolDefs('assessor')`, `briefPath('assessor')`).

- [ ] **Step 1: Write the failing tests**

```ts
// batcher.test.ts (vi.useFakeTimers)
it('fires after a quiet period, and no later than the max wait', () => { /* poke at 0, 20s, 40s, 60s… with quiet 30s/max 120s → fires once at 120s */ })
// runner.test.ts (assessQuietMs: 0)
it('an announcement starts one assessor on a running dependent, beside its implementer', async () => {
  // Down running its implementer on t1 (no cross-feature deps on t1), t2 waiting depends on Up/t1; Up's implementer announces
  // → an assessor session is created for Down (workflow kind 'assessor', cwd Down's clone); Down's live implementer is unchanged
  // → its prompt contains '## Messages' and the announcement
})
it('an absorbed report edits the waiting task, records the call and queues a message for the running session', async () => {
  // assessor calls report_assessment absorbed with calls [{ text, taskId: 't2' }], taskEdits [{ id: 't2', now: 'uses Execute' }], tellRunning 'x'
  // → view(down).tasks t2.now === 'uses Execute'; calls[0].text; fake.sent includes [implSession, TELL_RUNNING('x'), 'later']
})
it('edits that would break the plan go back to the assessor', async () => { /* taskEdits on an implementing task → tool error contains 'out of date' */ })
it("an assessor's plan change never starts an assessor back on the feature it came from (Review Focus 2)", async () => {
  // A and B depend on each other's later tasks (no deadlock); A's announce → B's assessor absorbs with an edit → plan_changed to A,
  // trail [A, B] → no assessor session is created for A
})
it('a card accepted after its task started is refused and stays (Review Focus 4)', async () => {
  // absorbChanges ask → apply_calls card editing t2; t2 starts implementing; act answer_ask accept → rejects /out of date/; asks still has it
})
it('after a restart no assessor starts on its own; Resume starts one (Review Focus 3)', async () => {
  // assessor running for Down; shutdown; new runner → no new assessor session; Down paused; act resume → assessor created with the same messages
})
it('a failed assessor needs you and Retry runs it again', async () => { /* session error for the assessor → featureAttention needs_you assessor_failed; act retry → new assessor session */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/batcher.test.ts server/workflow/runner.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement as in Interfaces.**

- [ ] **Step 4: Run the tests and the suite**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/ && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/workflow/batcher.ts server/workflow/batcher.test.ts server/workflow/runner.ts server/workflow/runner.test.ts
git commit -m "feat(workflow): assessors sort messages for a feature, with the absorbChanges gate and answerable cards"
```

---

### Task 9: The runner handles task requests

**Files:**
- Modify: `server/workflow/runner.ts`
- Test: `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–8.
- Produces:
  - `request_task` in `toolJob`:
    - Who may call: the live implementer or fixer session (without `forTaskId`; with it → `'forTaskId is only for assessors.'`), or the assessor session (`forTaskId` required → `'Name the waiting task that needs it in forTaskId.'`). Any other session gets `NOT_LIVE`.
    - The target is `featureId`. It must be another live feature: the caller's own id gives `'Your own feature: add the work to your own task instead.'`; an unknown id gives `` `Sennit has no feature with that id. If no feature covers this work, call again with projectId (${projects}).` ``, where `projects` lists `name: id` for the known projects (`RunnerDeps.projects` gains `list(): ProjectInfo[]`). Or the target is `projectId`, a known git project.
    - With a feature target, it applies `task_requested` on the caller with a `PendingRequest` (`featureId`, the target's `projectId` and title). If the reply is ok, it sends `task_request` to the target with `assessFor(target)` and trail `[]`, then posts `request_received` with a `TaskRequestAsk` to the target.
    - With a project target, it applies `task_requested` with a `NewFeatureAsk` (no `featureId`).
  - `answerAsk` for `task_request`:
    - **accept**: refused with `` `${title} has no saved plan yet. Accept once its plan is saved.` `` while the target is in `requirements` or `planning`, and with `'The feature that asked for this task is gone. Decline it.'` when the requester is gone. The task is `action.task ?? ask.task`, validated with Task 4's `proposedTask` and built as a fresh task (`editTasks` adding it; it gets `requestedBy`). It is placed with `placeRequested`. For that call, the world shows the requester's task with the future ref already in its `dependsOn`, so a deadlock through the requester is found. A placement error throws. Then it applies `ask_answered` with `tasks`/`seq` and the trail of the request message, and posts `request_answered` accepted with `ref = formatRef(target, newId)` to the requester.
    - **decline**: `note` is required (`'Say why, so the other feature knows.'`). It applies `ask_answered` with `accept: false` and posts `request_answered` declined with the note.
  - `answerAsk` for `new_feature`:
    - **accept**: `this.create(ask.projectId, ask.task.title, startText)`. The `startText` is `` `${requesterTitle} asked for this work: ${why}\n\nProposed task: ${title}\nNow: …\nWant: …\nDone when: …` ``. Then it applies `ask_answered` accept on the requester, posts `request_target_created`, sends `task_request` to the new feature, and posts its `request_received`.
    - **decline**: `ask_answered` with `accept: false` (the machine handles the requester's task).
  - Auto-accept (the hook from Task 8): after an assessment is applied, for each `task_request` ask that is now `size: 'small'` while the target's gate `taskRequests` is `auto`, it runs the accept path. A refusal is logged, and the card stays for the person.
  - `remove(featureId)`, on the way out:
    - for every other feature with a pending request whose `featureId` is the removed one, it posts `request_answered` declined with `` `${title} was deleted.` `` (Review Focus 1);
    - for every feature with `task_request` asks from the removed feature, it posts `asks_withdrawn`.
  - `ctx()` for a done feature reopening needs the clone's HEAD: `answerAsk` passes the clone as `apply` does today.

- [ ] **Step 1: Write the failing tests**

```ts
it('an implementer requests a task: it parks, the target gets a card, Accept adds the task and the requester resumes once it is approved', async () => {
  // Down (p2) implementer calls request_task(featureId: up.id, task, why) → reply REQUESTED_REPLY(up.title)
  // finish_task with nothing committed → PARKED_REPLY; Down's task blocked
  // Up's assessor runs (task_request is assessed) → report requests [{ messageId, size: 'small', note }]
  // taskRequests ask (default) → view(up).asks[0] kind task_request, size 'small'
  // act(up, answer_ask accept) → Up has the new task with requestedBy; Down's task dependsOn has `${up.id}/<newId>`
  // Up's new task approved → Down links a snapshot and starts a new implementer whose prompt has '## Picking up'
})
it('with taskRequests auto, a small request is added without a card', async () => { /* … */ })
it('a declined request sends the requester to needs you with the note', async () => { /* request_declined, detail contains the note */ })
it('a request to a done feature reopens it on Accept (Review Focus 5)', async () => {
  // Up done (one approved task, pushed); accept → Up running, implementer started in the same clone; approve → push target moves, pushed
})
it('a request that would deadlock is placed earlier, and the card answer says so', async () => { /* the new task's order is before the task waiting on the requester */ })
it('deleting the target of a pending request sends the requester to needs you (Review Focus 1)', async () => {
  // request pending on Up; runner.remove(up.id) → Down's task needs_you request_declined, detail `${up.title} was deleted.`
})
it('a request naming a project starts a new feature on Accept', async () => {
  // request_task(projectId: p1) → Down's asks has new_feature; accept → a new feature in p1 in requirements with the start text;
  // Down's pending request has that featureId; the new feature has a task_request ask; accept is refused until its plan is saved
})
it('accept is refused while the target has no saved plan', async () => { /* message as specified */ })
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/runner.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement as in Interfaces.** Wire `projects.list()` in `server/app.ts` (where the runner's deps are built) and in the test helpers.

- [ ] **Step 4: Run the tests and the suite**

Run: `cd D:/projects/sennit && npx vitest run server/workflow/ && npm test && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add server/ test/
git commit -m "feat(workflow): features request tasks from each other, through the taskRequests gate"
```

---

### Task 10: End to end with the fake Claude

**Files:**
- Modify: `test/fake-claude/fake-claude.mjs`, `test/fake-claude/fake-claude.test.ts`, `test/e2e-workflow.test.ts`
- Create: `test/scenarios/wf-implementer-request.json`, `test/scenarios/wf-assessor-size.json`, `test/scenarios/wf-implementer-resume.json` (and any planning/requirements variants the flow needs)

**Interfaces:**
- Produces:
  - Fake Claude: before a step runs, every string value in it that is exactly `"$ENV:NAME"` is replaced with `process.env.NAME`; an unset variable fails the scenario (exit 3). Documented in the header comment.
  - The e2e harness: `claudeCommand` passes `fakeLaunch(scenario, vars)`, where `vars` is a mutable record the test fills (for example `FAKE_TARGET_FEATURE` once Up exists) before the session that needs it starts.

- [ ] **Step 1: Write the failing tests**

```ts
// fake-claude.test.ts
it('substitutes $ENV: values in steps', async () => { /* an mcp step with arguments { featureId: '$ENV:FAKE_X' } → the recorded mcp_message has featureId 'f-123' */ })
// e2e-workflow.test.ts
it('two features: one requests a task from the other, which adds it, and the first resumes once it is approved', async () => {
  // Up: requirements → planning (one task) → implementer → clean review → approved (done, pushed to sennit/<up>)
  // Down (same repo): requirements → planning (one task) → implementer calls request_task(featureId: $ENV:FAKE_TARGET_FEATURE) then finish_task
  // → Up's assessor sizes the request small; POST /api/features/<up>/act answer_ask accept → Up reopens, implements, approved
  // → Down's task stacks Up's work and a new implementer finishes it; both branches pushed; project folder untouched
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd D:/projects/sennit && npx vitest run test/fake-claude/fake-claude.test.ts test/e2e-workflow.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the substitution and write the scenarios** (copy the shape of `wf-implementer.json` and `wf-reviewer-clean.json`; the assessor scenario calls `report_assessment` with `result: 'absorbed'` and `requests: [{ messageId: '$ENV:FAKE_REQUEST_MESSAGE', … }]`. A number can't come from `$ENV:`, so the substitution turns an all-digit value into a number).

- [ ] **Step 4: Run everything**

Run: `cd D:/projects/sennit && npm test && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add test/
git commit -m "test(e2e): a task request round trip between two features with the fake Claude"
```
