# Background Task Tray Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the "N background tasks" header chip with a tray above the message box that lists a session's background tasks, shows a shell's latest output, and stops one task at a time, while the user's Stop ends only the turn.

**Architecture:**
- **Server.** It forwards three things from Claude's stream-json control channel (`perTaskStopAffordance`, `stop_task`, `get_task_output`) and keeps the live task set (ids plus `ambient`) in each session's summary.
- **Page.** It builds the task list from the session's event log, the same way it builds subagents. Running status comes from the server's live set. A logged `tasks.cleared` marker hides finished rows in both the tray and the subagent panel.

**Tech Stack:**
- TypeScript on Node for the server, with Sennit's own HTTP routes and SSE.
- React and Vite with CSS modules for the page.
- Vitest, with `test/fake-claude/fake-claude.mjs` standing in for the CLI.

**Spec:** `docs/superpowers/specs/2026-12-09-background-tasks-design.md`. Mockup: `.superpowers/brainstorm/16696-1796884496/content/tray-states.html`, which is local only. If it's missing, the spec's tray section is the reference.

## Global Constraints

- **Protocol contract:** `spikes/stream-json/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`. No probes for patch-version gaps.
- **Never touch the user's running Sennit:** stay away from `~/.sennit`, `dist/` and port 7373. Browser checks use a scratch `SENNIT_HOME` and another port.
- **Vitest:** run from `D:/projects/sennit` (upper-case D). Single files with `npx vitest run <path>`, everything with `npm test`.
- **Long-running processes on Windows:** start them with PowerShell, not Bash.
- **Copy, exactly:**
  - "N running in the background"
  - "Watching (N)"
  - "Finished (N)"
  - "Nothing running · N finished"
  - "Clear"
  - "Stop"
  - "stopping…"
  - "No output for this task."
  - "Output isn't available after Claude restarted."
- **Elapsed time** uses `formatDuration` from `web/src/format.ts` ("12m 04s").
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A task that never reports an end** because the process exited or Sennit restarted. It must show as finished ("stopped"), not running forever. Running means in the server's `liveTasks` and nothing else. Pinned in Task 5.
2. **The user's Stop leaves background work running, but a workflow interrupt doesn't.** One path must not leak into the other. Pinned in Task 4.
3. **Clear while a task is running.** That task stays. A task that finishes after the Clear shows up under Finished. Pinned in Task 5.
4. **Output requested for a task whose process is gone, or which Claude refuses** (an agent id, an ended task's file deleted). The view shows a message, never a stack or a spinner that never stops. Pinned in Tasks 4 and 6.
5. **Output with escape codes or carriage-return progress bars.** It must show as plain text without garbage. Pinned in Task 4: the server strips with `stripAnsi`.

---

### Task 1: Protocol fields, event types and the initialize flag

**Files:**
- Modify: `shared/types.ts:23-24` (`task` and `background` events; add `tasks.cleared`)
- Modify: `server/claude/translate.ts:98-123`
- Modify: `server/claude/connection.ts:288` (initialize)
- Test: `server/claude/translate.test.ts`, `server/claude/connection.test.ts`

**Interfaces:**
- Produces, in `shared/types.ts`:
  - `export type BackgroundTask = { id: string; description: string; kind?: string; subagentType?: string; parentTaskId?: string; ambient?: true }`
  - `NormalizedEvent` members:
    - `{ type: 'task'; taskId: string; toolUseId?: string; kind?: string; status: string; description?: string; summary?: string }`. `kind` is now optional.
    - `{ type: 'background'; tasks: BackgroundTask[] }`
    - `{ type: 'tasks.cleared' }`

- [ ] **Step 1: Write the failing tests**

  In `translate.test.ts`:
  - `it('background_tasks_changed keeps kind, subagent type, parent and ambient')`
    - Frame `tasks: [{task_id:'b1', task_type:'local_bash', description:'npm run dev'}, {task_id:'w1', task_type:'monitor_mcp', description:'watch', ambient:true}, {task_id:'a2', task_type:'local_agent', subagent_type:'general-purpose', parent_task_id:'a1', description:'x'}]`
    - Expect `tasks` toEqual `[{id:'b1', description:'npm run dev', kind:'local_bash'}, {id:'w1', description:'watch', kind:'monitor_mcp', ambient:true}, {id:'a2', description:'x', kind:'local_agent', subagentType:'general-purpose', parentTaskId:'a1'}]`.
    - Absent fields are absent, not `undefined` keys.
  - `it('task_notification without task_type has no kind')`
    - `{subtype:'task_notification', task_id:'b1', status:'completed', summary:'ok', output_file:'f'}` → the event has no `kind` property.
    - `task_started` with `task_type:'local_bash'` → `kind:'local_bash'`.

  In `connection.test.ts`, extend the existing `it('initializes with a fail-closed gate hook …')` (line 129): the transcript's initialize request has `perTaskStopAffordance: true`.

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run server/claude/translate.test.ts server/claude/connection.test.ts`
  Expected: the three assertions above FAIL.

- [ ] **Step 3: Implement**
  - Change the types as listed under Interfaces.
  - In `translateTask`, set `kind` only when `str(f.task_type)`. Drop the `'agent'` default.
  - In the `background_tasks_changed` case, map the optional fields with `str(...)` guards and `ambient: true` only when `t.ambient === true`.
  - Add `perTaskStopAffordance: true` to the initialize `request`.
  - Fix any compile errors from `kind` becoming optional: `npx tsc -p . --noEmit` or the repo's typecheck script.

- [ ] **Step 4: Run and see them pass**

  Run: the same command, then `npm test`.
  Expected: all PASS.

- [ ] **Step 5: Commit**

  `feat(tasks): keep background task kind and ambient flag; declare per-task stop`

---

### Task 2: `stopTask` and `taskOutput` on the connection

**Files:**
- Modify: `server/claude/connection.ts` (the `ClaudeConnection` interface at :39 and the class)
- Modify: `test/fake-claude/fake-claude.mjs` (scenario `controlReplies`)
- Test: `server/claude/connection.test.ts`, `test/fake-claude/fake-claude.test.ts`

**Interfaces:**
- Produces, on `ClaudeConnection`:
  - `stopTask(taskId: string): Promise<void>` sends `{subtype:'stop_task', task_id}`.
  - `taskOutput(taskId: string): Promise<TaskOutput>` sends `{subtype:'get_task_output', task_id}`.
- Exported from `shared/types.ts`: `export type TaskOutput = { output: string; totalBytes: number; truncated: boolean }`.
- `taskOutput` maps `total_bytes` to `totalBytes`, passes `output` through `stripAnsi` (from `server/claude/sanitize.ts`), and keeps only the text after the last `\r` on each line, so carriage-return progress bars collapse.
- A Claude error reply rejects. Both use the existing private `request()` with its timeout.
- Fake: scenario field `"controlReplies": { "<subtype>": { ...response } }`. A control request whose subtype is listed gets that response instead of `{}`. The key `"<subtype>!error"` replies `{subtype:'error', error:'<value>'}`.

- [ ] **Step 1: Write the failing tests** in `connection.test.ts`:
  - `it('stopTask sends stop_task with the task id')`: the transcript has `request: {subtype:'stop_task', task_id:'b1'}`.
  - `it('taskOutput returns the tail, plain text')`
    - Fake reply `{output:'\u001b[32mready\u001b[0m\n10%\r55%\r100%\n', total_bytes:9000, truncated:true}`.
    - Expect `{output:'ready\n100%\n', totalBytes:9000, truncated:true}`.
  - `it('taskOutput rejects when Claude refuses')`: `controlReplies: {'get_task_output!error': 'not a shell task'}` rejects with that message.

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run server/claude/connection.test.ts`
  Expected: FAIL, the methods don't exist yet.

- [ ] **Step 3: Implement** the fake's `controlReplies` (document it in the header comment beside the other scenario fields), then the two methods. Check how `request()` surfaces error replies today and reuse that.

- [ ] **Step 4: Run and see them pass**

  Run: the same command plus `npx vitest run test/fake-claude`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(tasks): stop a task and read its output over the control channel`

---

### Task 3: The live task set replaces the count

**Files:**
- Modify: `shared/types.ts:80` (`SessionSummary.backgroundTasks` becomes `liveTasks`)
- Modify: `server/sessions/manager.ts:69,283,346,363,533,574`
- Modify: `server/store/session-log.ts:10` (the `Omit` list)
- Modify: `web/src/components/Conversation.tsx:173`. Delete the chip now; the tray replaces it in Task 6.
- Modify: `test/scenarios/background.json` (add `task_type`). Create: `test/scenarios/background-ambient.json`
- Test: `server/sessions/manager.test.ts:356-390`

**Interfaces:**
- Produces: `SessionSummary.liveTasks: { id: string; ambient: boolean }[]`. Ambient tasks are included and marked. It's emptied when the Claude process exits.
- `Session.liveTasks` (internal) has the same shape.

- [ ] **Step 1: Update the tests**
  - Rewrite the two existing background tests (lines 356, 379) to assert `liveTasks` toEqual `[{id:'bg1', ambient:false}]`, and `[]` after the restart.
  - Add `it('an ambient watcher is live and marked, and still keeps the session awake')`:
    - `background-ambient.json` emits one task with `ambient: true`.
    - Expect `liveTasks` toEqual `[{id:'w1', ambient:true}]`.
    - After a `tick` past the idle time, the state is not `asleep`.

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run server/sessions/manager.test.ts`
  Expected: FAIL, `liveTasks` is undefined.

- [ ] **Step 3: Implement**
  - Rename the field.
  - On a `background` event, map the tasks to `{id, ambient: t.ambient === true}`.
  - Set it to `[]` on exit.
  - Make the idle check `s.liveTasks.length > 0`.
  - Fix every compile error that mentions `backgroundTasks` (`grep -rn backgroundTasks server web shared`).

- [ ] **Step 4: Run and see them pass**

  Run: `npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(tasks): sessions carry their live task set, watchers included`

---

### Task 4: Stop, output and Clear through the manager and routes; workflows stop everything

**Files:**
- Modify: `server/sessions/manager.ts` (the `interrupt` at :230; new methods)
- Modify: `server/http/routes.ts` (next to `POST /api/sessions/:id/interrupt` at :420)
- Modify: `server/workflow/runner.ts:26,535-542`
- Test: `server/sessions/manager.test.ts`, `server/http/routes.test.ts`, `server/workflow/runner.test.ts` (or wherever the runner's `WorkflowSessions` fake lives)

**Interfaces:**
- Consumes: `ClaudeConnection.stopTask`/`taskOutput` (Task 2), `Session.liveTasks` (Task 3).
- Produces, on `SessionManager`:
  - `interrupt(id: string, opts?: { stopTasks?: boolean }): Promise<void>`. With `stopTasks`, it interrupts and then calls `stopTask` for every id in `liveTasks`, ambient included, ignoring each one's errors.
  - `stopTask(id: string, taskId: string): Promise<void>`
  - `taskOutput(id: string, taskId: string): Promise<TaskOutput>`. With no running process it throws `new NotRunning()`, a small exported error class in `manager.ts`.
  - `clearFinishedTasks(id: string): void` records `{type:'tasks.cleared'}` through `record`, so it's logged and pushed. Nothing goes to Claude.
- Routes:
  - `POST /api/sessions/:id/tasks/:taskId/stop` → `{}`
  - `GET /api/sessions/:id/tasks/:taskId/output` → `TaskOutput`. `NotRunning` maps to `HttpError(409, "Output isn't available after Claude restarted.")`. A Claude refusal maps to `HttpError(409, 'No output for this task.')`.
  - `POST /api/sessions/:id/tasks/clear-finished` → `{}`
- `WorkflowSessions.interrupt(id: string, opts?: { stopTasks?: boolean })`. The runner's `interruptQuietly` passes `{ stopTasks: true }`. The user's `POST /api/sessions/:id/interrupt` passes nothing.

- [ ] **Step 1: Write the failing tests**
  - `manager.test.ts`, `it('a plain interrupt leaves live tasks alone; stopTasks stops each one')`:
    - Use a scenario with two live tasks.
    - After `interrupt(id)`, the transcript has no `stop_task`.
    - After `interrupt(id, {stopTasks:true})`, it has `stop_task` for both ids.
  - `manager.test.ts`, `it('clearFinishedTasks logs a tasks.cleared event')`: `events(id)` ends with `{type:'tasks.cleared'}`.
  - `routes.test.ts`:
    - `it('reads a task’s output and stops it')`: 200 with `{output, totalBytes, truncated}`, and the stop gives 200 `{}`.
    - `it('output for a session with no Claude running is 409 with the restart text')`.
    - `it('a refused output request is 409 "No output for this task."')`.
    - Add the three new routes to the unknown-session 404 table at line 341.
  - Runner test: `it('a workflow interrupt asks to stop background tasks too')`: the fake `interrupt` was called with `{ stopTasks: true }`.

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run server/sessions/manager.test.ts server/http/routes.test.ts server/workflow`
  Expected: FAIL.

- [ ] **Step 3: Implement** the methods, the routes (copy the style of the neighbouring routes and their `session(id)` lookup), and the runner change.

- [ ] **Step 4: Run and see them pass**

  Run: `npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(tasks): stop, read and clear background tasks; workflow interrupts stop them`

---

### Task 5: Build the task list from the log

**Files:**
- Create: `web/src/backgroundTasks.ts`
- Test: `web/src/backgroundTasks.test.ts`

**Interfaces:**
- Consumes: `EventEnvelope`, `BackgroundTask` (Task 1); `SessionSummary.liveTasks` (Task 3).
- Produces:

```ts
export type TaskRow = {
  id: string; description: string; kind?: string; startedAt?: string // the first envelope `at` naming the task
  toolUseId?: string; parentTaskId?: string; subagentType?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'; summary?: string; ambient: boolean
  hasOutput: boolean // kind is not local_agent / local_workflow, and it isn't a kind-less task with a toolUseId
}
export type TaskList = { running: TaskRow[]; watching: TaskRow[]; finished: TaskRow[] }
export function listBackgroundTasks(events: EventEnvelope[], live: { id: string; ambient: boolean }[]): TaskList
/** Ids (task ids and Agent tool-use ids) that had finished when the last tasks.cleared was logged. */
export function clearedIds(events: EventEnvelope[]): Set<string>
```

Rules, each one a test:
- **Which tasks are listed:** only ids that appeared in some `background` event.
- **Kind** comes from the first `background` entry or `task` event that has one.
- **Status:**
  - `running` exactly when the id is in `live`;
  - otherwise the last `task` status if it is `completed`/`failed`/`stopped`;
  - otherwise `stopped`.
- **Groups:**
  - `watching` = running and `ambient` (taken from `live`);
  - `running` = running and not ambient;
  - `finished` = the rest, minus `clearedIds`.
- **Order:** running and watching in start order; finished newest end first.
- **`clearedIds`:** a task id is cleared when its end `task` event, or its absence from a later `background` set, comes before the last `tasks.cleared`. An Agent tool-use id is cleared when its `task` end status, or its `tool.result` when it has no task frames, comes before the marker.

- [ ] **Step 1: Write the failing tests** in `backgroundTasks.test.ts`, one `it` per rule above, using small hand-built envelope arrays. Include:
  - `it('a task with no end and no live id after a restart is stopped, not running')`
  - `it('Clear keeps a running task and lets a later finish show')`
  - `it('kind comes from the start, not the notification')`
  - `it('a nested task is listed with its parentTaskId')`
  - `it('agent tasks have no output; shells and unknown kinds do')`

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run web/src/backgroundTasks.test.ts`
  Expected: FAIL, the module is missing.

- [ ] **Step 3: Implement** both functions. One pass over the events is enough.

- [ ] **Step 4: Run and see them pass**

  Run: the same command.
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(web): build the background task list from the session log`

---

### Task 6: The tray

**Files:**
- Create: `web/src/components/TaskTray.tsx`, `web/src/components/TaskTray.module.css`
- Modify: `web/src/components/Conversation.tsx`. Render `<TaskTray>` between `<Timeline>` and `<TurnFooter>`, and wire the agent ›.
- Modify: `web/src/components/TurnFooter.tsx`. Export `useNow` for the ticking elapsed time.
- Modify: `web/src/components/AgentRow.tsx`. Add `data-agent-id={item.id}` to its root, for scrolling.
- Modify: `web/src/subagents.ts`. Add `topAgentFor`.
- Test: `web/src/components/TaskTray.test.tsx`, `web/src/subagents.test.ts`

**Interfaces:**
- Consumes: `listBackgroundTasks`, `TaskRow` (Task 5); the routes (Task 4); `formatDuration`; `get`/`post` from `web/src/api.ts`.
- Produces:
  - `export function TaskTray({ sessionId, tasks, onOpenAgent }: { sessionId: string; tasks: TaskList; onOpenAgent(toolUseId: string): void })`
  - In `subagents.ts`: `export function topAgentFor(agents: ActionItem[], toolUseId: string): string | undefined` returns the top-level agent whose subtree contains `toolUseId`, or the agent itself.
- In `Conversation`:
  - `onOpenAgent` maps to `topAgentFor` and then `select(id)` when wide.
  - Otherwise it calls `document.querySelector('[data-agent-id="…"]')?.scrollIntoView({block:'center'})`.

What the tray does (layout and sizes per the mockup):
- **No tray at all** when every list is empty.
- **Collapsed header**, one of:
  - "▸ ● N running in the background", with the running descriptions joined by " · " and cut off with an ellipsis;
  - "▸ Watching (N)" in muted text, when only watchers are live;
  - "▸ Nothing running · N finished" plus a Clear button, when only finished tasks are left.
- **Open or closed** is remembered per session in `localStorage` key `sennit.tray.<sessionId>`. It's guarded like `web/src/theme.ts:12`.
- **Running row:**
  - the description, the raw `kind` (shown as "shell" for `local_bash`, "agent ›" for agents), elapsed time `formatDuration(now - startedAt)`, and a Stop button;
  - on Stop, it posts to the stop route and shows "stopping…" until the row leaves `running`.
- **A `hasOutput` row, clicked,** toggles an output box:
  - it calls GET output on open, then every 3000 ms while open and running, and once more when the row leaves running;
  - on a 409 it shows the error message text.
- **An agent row, clicked,** calls `onOpenAgent(toolUseId)`. There's no › when `subagentType === 'main-session'` or there's no `toolUseId`.
- **Watching:** a muted "Watching (N)" fold under the running rows. Its rows behave like running rows.
- **Finished:** a "Finished (N)" fold with Clear, which posts to clear-finished. Each row is dimmed and shows done/failed/stopped, with its summary on the line below.

- [ ] **Step 1: Write the failing tests**

  `TaskTray.test.tsx`, with `get`/`post` mocked and fake timers:
  - `it('renders nothing with no tasks')`
  - `it('collapsed: count and descriptions')`
  - `it('only watchers: muted Watching line, no running count')`
  - `it('only finished: Nothing running · 2 finished with Clear, which posts clear-finished')`
  - `it('Stop posts and shows stopping…')`
  - `it('opening a shell row polls output every 3 s while running and stops polling when closed')`
  - `it('a 409 shows its message in the output box')`
  - `it('an agent row calls onOpenAgent; a main-session row has no link')`
  - `it('remembers open per session')`

  `subagents.test.ts`: `it('topAgentFor finds the top-level agent above a nested call')`.

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run web/src/components/TaskTray.test.tsx web/src/subagents.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement** the tray and its CSS module, using the tokens in `web/src/styles/tokens.css`:
  - rows 24px, the same as `AgentRow.module.css`;
  - the tray background `var(--rail)`, the border `var(--line)`;
  - output in `var(--mono)` at 11.5px, about 5 lines max, scrolled to the end.

  Then wire `Conversation.tsx`.

- [ ] **Step 4: Run and see them pass**

  Run: `npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(web): background task tray above the message box`

---

### Task 7: Finished agents fold and clear in the subagent panel

**Files:**
- Modify: `web/src/components/SubagentPanel.tsx`, `web/src/components/SubagentPanel.module.css`
- Modify: `web/src/components/Conversation.tsx`. Pass `clearedIds(events)` and the `sessionId` to the panel.
- Test: `web/src/components/SubagentPanel.test.tsx`

**Interfaces:**
- Consumes: `clearedIds` (Task 5), `agentInfo` (`web/src/timeline.ts:287`), and the clear-finished route (Task 4).
- Produces: `SubagentPanel` props gain `sessionId: string; cleared: Set<string>`.
  - Running agents are listed as today.
  - Others go under a "Finished (N)" fold, open by default so today's view doesn't change, with Clear.
  - Agents in `cleared` are left out, unless they're running.
  - `pickAgent` gets the filtered list.

- [ ] **Step 1: Write the failing tests**
  - `it('finished agents sit under Finished (N) with Clear, which posts clear-finished')`
  - `it('a cleared finished agent is hidden; a cleared id that is running again is shown')`

- [ ] **Step 2: Run and see them fail**

  Run: `npx vitest run web/src/components/SubagentPanel.test.tsx`
  Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run and see them pass**

  Run: `npm test`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `feat(web): fold and clear finished agents in the subagent panel`

---

### Task 8: Browser check and close the ticket

**Files:**
- Modify: `docs/tickets/2026-12-08-see-background-tasks.md`. Set `status: done`, add a `closed:` line, and add a short "Done" note pointing at the spec.

- [ ] **Step 1: Build and start a scratch Sennit.** Use PowerShell, a scratch `SENNIT_HOME` (a new temp folder) and a port other than 7373. Use the repo's `npm run build` and start command, as the run skill or the README describes.
- [ ] **Step 2: Create a real session** that runs `node -e "setInterval(()=>console.log(Date.now()),1000)"` with `run_in_background`, and starts one background Agent.
- [ ] **Step 3: Check with a headless Edge screenshot at 1280×800 and at 900×800:**
  - the tray is collapsed with the right count;
  - opened, the shell output updates;
  - the agent › selects it in the panel (wide) or scrolls to it (narrow).
- [ ] **Step 4: Press Stop on the turn** while it runs. Both background tasks keep running.
- [ ] **Step 5: Press the shell's Stop.** It moves to Finished as stopped.
- [ ] **Step 6: Press Clear and reload.** Finished stays cleared.
- [ ] **Step 7: Stop the scratch server** and record any defects as new tickets. Commit the ticket change:

  `chore: close the background tasks ticket`
