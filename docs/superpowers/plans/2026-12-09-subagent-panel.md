# Subagent Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Subagent work leaves the conversation. Wide session screens show it in a side panel; elsewhere it opens in place. The main session's back-to-back tool calls fold into one row.

**Architecture:** Most of the work is pure timeline steps in `web/src`, testable without a DOM:
- agent status and "stopped" detection in `buildTimeline`;
- a `foldRuns` step;
- a subagent list and selection rule.

Then come new row components (`AgentRow`, `RunRow`) and a `SubagentPanel`. `Conversation` gets an opt-in `subagentPanel` prop that wraps it in a two-track grid when the view is wide. On the server, one change: `Decision` carries the asking call's `toolUseId`, so a card can name its subagent.

**Tech Stack:** React 19, TypeScript, CSS modules, `@tanstack/react-virtual`, Vitest + Testing Library (jsdom), headless Edge for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-09-subagent-panel-design.md` (ticket `docs/tickets/2026-12-08-subagent-work-floods-the-chat.md`)

## Global Constraints

- Server and event format: the only change is optional `Decision.toolUseId`.
- Agent rows, run rows and panel list entries are **one line, fixed height, in every state**. Text clips (ellipsis), never wraps.
- Lists only grow at the bottom; entries are never reordered or removed.
- A failed call (`result.ok === false`) is never folded into a run.
- Decision cards stay top-level in the conversation (they are today; don't change that).
- Wide mode only in the session view (`App.tsx`); the feature screen (`FeatureLeft.tsx`) always uses in-place mode.
- Starting numbers, tuned in Task 6: panel track `300px`; wide when the session view is `>= 1000px` wide; wide column max `760px` (normal stays `--column-max: 660px`).
- An agent is an action named `Agent` or `Task`.
- Run single test files from `D:/projects/sennit` (capital D).
- UI must be checked in a real browser (headless Edge, scratch `SENNIT_HOME`). Never touch `~/.sennit` or restart the user's Sennit.

## Review Focus

- **An agent cut off by a stopped turn must not keep a live dot**, or the panel follows it forever. Task 2 test: an agent with no result, then `turn.done`, is `stopped`. Task 5 test: `pickAgent` then follows a newer running agent.
- **A background agent** (result arrives at once, task `progress` continues) must stay running past `turn.done` and end on the final task status or on `session.exited`. Task 2 tests.
- **An approval card from a subagent's call** must still render in the conversation (top level) and name the agent. With no `toolUseId`, it must render exactly as today. Task 2 and Task 4 tests.
- **A run whose middle call fails** must show run, failed row, run, with the failure visible without clicking. Task 3 test.
- **Switching sessions** must reset the panel's pick; switching window width must not lose the session's scroll place. Task 5 test (pick reset); Task 6 browser check (scroll place).

---

### Task 1: Decisions carry the asking call's id

**Files:**
- Modify: `shared/types.ts` (the `Decision` type)
- Modify: `server/claude/connection.ts` (`openPermission`)
- Test: `server/claude/connection.test.ts`

**Interfaces:**
- Produces: `Decision.toolUseId?: string`, with the doc comment `/** The tool call that asked, when Claude named it: ties a card to the subagent the call belongs to. */`

- [ ] **Step 1: Write the failing tests** next to the existing `can_use_tool` tests (around `connection.test.ts:559`):
  - A `can_use_tool` request with `tool_use_id: 't'` emits a `decision.open` whose `decision.toolUseId === 't'`.
  - One without `tool_use_id` emits a decision with no `toolUseId` property.
- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run server/claude/connection.test.ts`
Expected: FAIL on the `toolUseId` assertion.
- [ ] **Step 3: Implement.** In `openPermission`, after `newDecision`, add `if (toolUseId !== undefined) decision.toolUseId = toolUseId`.
- [ ] **Step 4: Run the tests and typecheck, and see them pass**
Run: `cd D:/projects/sennit && npx vitest run server/claude/connection.test.ts && npm run typecheck`
Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(decisions): a decision carries the tool call that asked`.

### Task 2: Agent status and decision labels in the timeline

**Files:**
- Modify: `web/src/timeline.ts`
- Test: `web/src/timeline.test.ts`

**Interfaces:**
- Produces, in `web/src/timeline.ts`:
  - `export const isAgent = (item: TimelineItem): item is ActionItem`: `kind === 'action'` and `name` is `'Agent'` or `'Task'`. Also export the `ActionItem` type.
  - The action variant gains `stopped?: true`, set by `buildTimeline` only on agents.
  - The decision variant gains `agentLabel?: string`.
  - `export type AgentStatus = 'running' | 'done' | 'failed' | 'stopped'`
  - `export type AgentInfo = { status: AgentStatus; description: string; calls: number; now?: string }`
  - `export function agentInfo(item: ActionItem): AgentInfo`

**Rules:**
- `description` is `actionSummary(item.name, item.input)`.
- `calls` counts every action among the descendants, at any depth, including nested agents and their calls.
- `now` is `actionSummary` of the last descendant action with no result. It is set only while `status === 'running'`.
- Status:
  - `failed` if `result?.ok === false` or `task?.status === 'failed'`.
  - Otherwise, when `task` is set: `running` while `task.status` is `'started'`, `'progress'`, `'running'` or `'pending'`, unless `stopped`. `done` when it is `'completed'`. `stopped` for anything else, or if `stopped` is set.
  - Otherwise (no task): `done` if there is a result, else `stopped` if `stopped` is set, else `running`.
- `stopped` (a new pass over events in order, after pass 2a):
  - On `turn.done`, every agent seen so far with no `tool.result` yet **and** no `task` is marked.
  - On `session.exited`, every agent seen so far that isn't finished is marked. Finished means it has a result and no task, or its task has a final status.
- `agentLabel`: when `decision.toolUseId` names an action, walk up through its parents, starting with the action itself, to the nearest agent. The label is that agent's `actionSummary`. Pass 2b's placement already records the parents (`placedUnder`); keep a full map of every action's `parentToolUseId` for this.

- [ ] **Step 1: Write the failing tests** in a new `describe('agents')`:
  - `isAgent` is true for `Agent` and `Task`, false for `Read` and for a `text` item.
  - `agentInfo` of an agent with 3 child calls (one of them a nested agent with 2 calls of its own) gives `calls === 5`.
  - An agent with no result whose latest child call `Read {file_path:'a.ts'}` has no result: `{ status: 'running', now: 'a.ts' }`. Use whatever `actionSummary` returns for that input.
  - With a result `ok: true`: `status: 'done'` and no `now`. With `ok: false`: `failed`.
  - An agent with no result, then `turn.done`: `stopped`.
  - A background agent: result `ok: true` at once, then a `task` with `status: 'progress'` and `toolUseId` set to the agent's id, then `turn.done`: still `running`. A later `task` with `'completed'` makes it `done`. Instead of that, a `session.exited` makes it `stopped`.
  - `decision.open` with `toolUseId: 'c1'`, where `c1` is a `Bash` call under agent `a1` (description `'Review task 3'`): the decision item has `agentLabel: 'Review task 3'` and is still in the top-level list. With no `toolUseId`, or one naming a top-level call: no `agentLabel` property.
- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run web/src/timeline.test.ts`
Expected: FAIL; the new exports are missing.
- [ ] **Step 3: Implement** the exports and the passes above in `web/src/timeline.ts`. The existing tests must stay green; new fields are added only where the rules set them.
- [ ] **Step 4: Run the tests and see them pass**
Run: `cd D:/projects/sennit && npx vitest run web/src/timeline.test.ts`
Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(timeline): agent status, call counts and decision agent labels`.

### Task 3: Fold runs of calls

**Files:**
- Modify: `web/src/timeline.ts`
- Test: `web/src/timeline.test.ts`

**Interfaces:**
- Consumes: `isAgent` (Task 2).
- Produces:
  - A new `TimelineItem` variant: `{ kind: 'run'; id: string; actions: ActionItem[] }`. `id` is the first action's id.
  - `export function foldRuns(items: TimelineItem[]): TimelineItem[]`: pure. It returns new arrays and doesn't mutate its input. It recurses into every action's `children`, returning copies with folded children.
  - `export function runSummary(actions: ActionItem[]): string`

**Rules:**
- **What folds:** a run is 2 or more adjacent `action` items, none of them an agent, none with `result?.ok === false`. Anything else ends the run, including an agent, a failed call, text, thinking, user, decision, notice, skill, turn or run.
- A run of one stays a plain action.
- `buildTimeline` does **not** call `foldRuns`; callers do. That keeps the existing timeline tests unchanged.
- **Summary text:** verbs are grouped in order of first appearance and joined with `, `. `Read`: "read N file(s)". `Grep`/`Glob`: "searched N time(s)". `Bash`/`PowerShell`: "ran N command(s)". `Edit`/`Write`/`NotebookEdit`: "edited N file(s)". Any other tool: "used <Name> N time(s)". Capitalise the first letter only.

- [ ] **Step 1: Write the failing tests** in `describe('foldRuns')`:
  - `[Read, Read, Grep]` becomes one `run` with 3 actions and `id` set to the first action's id. `runSummary` of it is `'Read 2 files, searched 1 time'`.
  - `[Read]` is unchanged.
  - `[Read, Read(failed), Read, Read]` becomes `[action Read, action Read(failed), run(2)]`.
  - `[Read, Read(failed), Read]` becomes three plain actions: a run of one is never a `run`.
  - `[Read, Agent, Read, Read]` becomes `[Read, Agent, run(2)]`, and the agent is never inside a run.
  - `[Read, text, Read]` is unchanged.
  - An agent whose children are `[Read, Read]` comes back with its `children` folded to one run. The input agent object is unchanged (the test keeps a reference and checks `children.length === 2`).
  - `runSummary` of `[Bash, Edit, Bash, WebFetch]` is `'Ran 2 commands, edited 1 file, used WebFetch 1 time'`.
- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run web/src/timeline.test.ts -t foldRuns`
Expected: FAIL.
- [ ] **Step 3: Implement** `foldRuns` and `runSummary`.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit** with the message `feat(timeline): fold runs of back-to-back tool calls`.

### Task 4: Agent rows and run rows, in place

**Files:**
- Create: `web/src/components/AgentRow.tsx`, `AgentRow.module.css`, `AgentRow.test.tsx`
- Create: `web/src/components/RunRow.tsx`, `RunRow.test.tsx` (reuses `ActionRow.module.css` classes where they fit)
- Create: `web/src/components/agentView.ts`
- Modify: `web/src/components/Item.tsx`: `action` → `isAgent(item) ? <AgentRow/> : <ActionRow/>`, and `run` → `<RunRow/>`
- Modify: `web/src/components/ActionRow.tsx`: stop rendering `item.task.summary` for agents. `AgentRow` owns it now.
- Modify: `web/src/components/DecisionCard.tsx`: `InlineDecision` passes `item.agentLabel`, and `DecisionCard` shows it as a note line `From subagent: <label>` in compact mode, styled like the `origin` note.
- Modify: `web/src/components/Conversation.tsx`: apply `foldRuns` after `splitUpNext`. Give `run` rows the `toolRow` class, like actions.
- Modify: `web/src/components/feature/FeatureLeft.tsx`: nothing, if it only renders `Conversation`. Confirm it does.

**Interfaces:**
- Consumes: `agentInfo`, `isAgent`, `foldRuns`, `runSummary`, and the `run` variant (Tasks 2 and 3).
- Produces in `agentView.ts`:
  - `export type AgentView = { mode: 'inline' } | { mode: 'panel'; selectedId: string | undefined; select(id: string): void }`
  - `export const AgentViewContext = createContext<AgentView>({ mode: 'inline' })`

**AgentRow:**
- One `<button>`, one line:
  - status: `●` with a live style while running; done, failed and stopped are dimmed; failed also gets the existing failed colour;
  - `description`;
  - then `now: <now>` while running, else the status word;
  - then `<calls>` with the title "tool calls".
- `aria-expanded` in inline mode; `aria-pressed` (selected) in panel mode.
- Inline mode: clicking toggles an area below the row. It holds the agent's `children` through `Item`, then `task.summary` if set. Closed by default.
- Panel mode: clicking calls `select(item.id)`, and nothing opens.

**RunRow:**
- One `<button>`: `▶`/`▼`, then `runSummary(actions)`. While any action in it has no result, the summary is followed by `· now: <actionSummary of the last action with no result>` on the same line.
- Clicking toggles the actions below it, rendered through `ActionRow`. Closed by default.

- [ ] **Step 1: Write the failing component tests:**
  - **AgentRow, inline (default context):** a running agent shows its description, `now: a.ts` and the count. Its children are not in the DOM until clicked. After a click they render, and `aria-expanded` is `true`. A done agent with `task.summary: 'All good'` shows the summary only when opened.
  - **AgentRow, panel:** in an `AgentViewContext.Provider` with `mode: 'panel'`, a click calls `select` with the agent id. No children render. `aria-pressed` is `true` when `selectedId` matches.
  - **RunRow:** shows `Read 2 files`. The actions are hidden until clicked. With the last action unresolved, the text contains `now:`.
  - **InlineDecision:** a decision item with `agentLabel: 'Review task 3'` shows `From subagent: Review task 3`. Without one, there's no such text. Mock the store the way `DecisionCard.test.tsx` does.
  - **Conversation:** extend `Conversation.test.tsx`. A log of `[Read, Read, Grep]` at top level renders one row button `Read 2 files, searched 1 time`, not three rows.
- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run web/src/components/AgentRow.test.tsx web/src/components/RunRow.test.tsx web/src/components/DecisionCard.test.tsx web/src/components/Conversation.test.tsx`
Expected: FAIL.
- [ ] **Step 3: Implement** the components and the wiring. Fixed height: `white-space: nowrap; overflow: hidden; text-overflow: ellipsis` on each text part. The row's height must not depend on its content.
- [ ] **Step 4: Run the tests and the full suite**
Run: `cd D:/projects/sennit && npx vitest run web/src/components && npm run typecheck`
Expected: PASS. Update existing tests that expected nested agent children to show without a click; that's a deliberate change (spec: agent rows never open by default).
- [ ] **Step 5: Commit** with the message `feat(web): one-line agent rows and folded runs of calls`.

### Task 5: The subagent panel and the wide session view

**Files:**
- Create: `web/src/subagents.ts`, `web/src/subagents.test.ts`
- Create: `web/src/components/SubagentPanel.tsx`, `SubagentPanel.module.css`, `SubagentPanel.test.tsx`
- Create: `web/src/useWide.ts` (a ResizeObserver hook)
- Modify: `web/src/components/Conversation.tsx`, `Conversation.module.css`
- Modify: `web/src/components/App.tsx`: `<Conversation subagentPanel>`
- Modify: `web/src/styles/tokens.css`: `--panel-width: 300px; --column-max-wide: 760px;`

**Interfaces:**
- Consumes: `isAgent`, `agentInfo`, `foldRuns`, `AgentViewContext`, `AgentRow` (Tasks 2–4).
- Produces:
  - `export function listSubagents(items: TimelineItem[]): ActionItem[]`: the top-level agents in timeline order. Nested agents are not listed.
  - `export function pickAgent(agents: ActionItem[], picked: string | undefined): string | undefined`: returns `picked` if it is in the list. Otherwise the last agent whose `agentInfo(...).status === 'running'`. Otherwise the last agent. Otherwise `undefined`.
  - `export const WIDE_MIN_PX = 1000`
  - `export function useWide(ref: RefObject<HTMLElement | null>, min: number): boolean`: false when `ResizeObserver` is missing (jsdom).
  - `SubagentPanel({ agents, selectedId, onSelect }: { agents: ActionItem[]; selectedId: string | undefined; onSelect(id: string): void })`
  - `Conversation` gains the prop `subagentPanel?: boolean`.

**Layout:**
- With `subagentPanel`, `Conversation` returns `<div className={styles.sessionView} data-wide={wide}>`. Inside go the existing `<main>` and, when wide, `<SubagentPanel/>`.
- `.sessionView[data-wide='true']` is `display: grid; grid-template-columns: minmax(0, 1fr) var(--panel-width);` and sets `--column-max: var(--column-max-wide)`. Header, rows, footer and composer all read `--column-max`, so they widen together.
- The track is reserved whenever wide. `SubagentPanel` renders an empty `<aside aria-label="Subagents">` when `agents` is empty, with no placeholder text.
- Without `subagentPanel` (the feature screen), nothing changes, and rows stay in inline mode.

**Selection:**
- `picked` is state in `Conversation`, reset when the session id changes.
- The selected id is `pickAgent(listSubagents(items), picked)`.
- Provide `AgentViewContext` with `mode: 'panel'` only when wide; otherwise `inline`.
- Clicking an agent row or a panel entry sets `picked`.

**SubagentPanel:**
- Heading "Subagents".
- One fixed-height entry per agent: status dot, description, count, done or dimmed. Each is a `<button aria-pressed>`.
- Below the entries, the selected agent's items: `foldRuns(selected.children)` through `Item`, then `task.summary`, in their own scroll area. This area sticks to the bottom when it was at the bottom, and stays put otherwise; reuse `STICK_PX` from `Conversation.tsx` (export it).
- Nested agents inside it render as `AgentRow`s in inline mode: wrap the detail in `AgentViewContext.Provider value={{ mode: 'inline' }}`.

- [ ] **Step 1: Write the failing unit tests** (`subagents.test.ts`):
  - `listSubagents` over `[text, Agent a1 (with nested Agent a2), Read, Agent a3]` returns `[a1, a3]`.
  - `pickAgent([a1 done, a3 running], undefined)` returns `'a3'`.
  - `pickAgent([a1 running, a3 done], undefined)` returns `'a1'`.
  - `pickAgent([a1 done, a3 done], undefined)` returns `'a3'`.
  - `pickAgent([a1, a3], 'a1')` returns `'a1'`, even if a3 is running.
  - `pickAgent([a1], 'gone')` falls back by the rule.
  - `pickAgent([], undefined)` is `undefined`.
  - A stopped a1 and a running a3 give `'a3'`.
- [ ] **Step 2: Write the failing component tests:**
  - **`SubagentPanel`:** with two agents, it lists both, in order. The selected one has `aria-pressed="true"`, and its folded child items render. Clicking the other calls `onSelect`. With `agents=[]`, it renders the `Subagents` aside with no entries and no text.
  - **`Conversation`** with `subagentPanel`: mock `useWide` (`vi.mock('../useWide.ts')`) to return true.
    - There's an `aside` named `Subagents`.
    - Clicking an agent row in the conversation marks the same agent `aria-pressed` in the panel, and nothing opens inline.
    - Re-rendering with a different `selectedSessionId` resets the pick: the newest running agent is selected again.
    - With `useWide` returning false: no aside, and the agent row opens inline.
  - **`Conversation`** without `subagentPanel`: never renders the aside, even with `useWide` mocked true.
- [ ] **Step 3: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run web/src/subagents.test.ts web/src/components/SubagentPanel.test.tsx web/src/components/Conversation.test.tsx`
Expected: FAIL.
- [ ] **Step 4: Implement** the modules, components, CSS and the `App.tsx` prop.
- [ ] **Step 5: Run the tests, the typecheck and the full suite**
Run: `cd D:/projects/sennit && npx vitest run web/src && npm run typecheck && npm test`
Expected: all PASS.
- [ ] **Step 6: Commit** with the message `feat(web): subagent panel beside the chat on wide screens`.

### Task 6: Browser check, tuning, close the ticket

**Files:**
- Modify: `web/src/styles/tokens.css` and `web/src/useWide.ts` (`WIDE_MIN_PX`), if tuning changes the numbers
- Modify: `docs/tickets/2026-12-08-subagent-work-floods-the-chat.md`: `status: closed`, plus a `## Done` note

**Setup:**
- Build: `npm run build`.
- Start a scratch Sennit with PowerShell (not Bash), as a background process: `$env:SENNIT_HOME = '<scratch dir>'; node <built cli> --no-open --port <free port>`. Use a scratch dir, never `~/.sennit`.
- Seed a session whose log has two agents (one done with 20+ calls, one running with a nested agent), a run of reads, a failed call, and a decision with `toolUseId` inside the running agent. Use the fake-Claude scenarios the HTTP tests use (`test/http-harness.ts`, `fakeLaunch`), or write the events straight into the scratch store.
- Screenshots: headless Edge (`msedge --headless --screenshot=<file> --window-size=W,H <url>`).

- [ ] **Step 1: 1920×1080.** The panel is in the right track, and the chat column has widened. The agent rows are one line. The card says `From subagent: …`. The failed call shows, and the run row shows its summary.
- [ ] **Step 2: 1920×1080 with a session that has no agents.** The chat column's left edge is at the same x as in Step 1; compare the screenshots. The track is empty.
- [ ] **Step 3: 1366×768.** No panel; agent rows open in place.
- [ ] **Step 4: The feature screen at 1920×1080.** No subagent panel; the Tasks panel is unchanged.
- [ ] **Step 5: Tune.** Pick the panel width, the wide column and `WIDE_MIN_PX` so that at 1920 the column has at least `var(--space-5)` of space either side, and at 1600 wide mode still fits. Re-shoot Step 1 after any change.
- [ ] **Step 6: Clean up.** Stop the scratch server with PowerShell `Stop-Process` on the PID you started, and only that PID. Delete the scratch dir.
- [ ] **Step 7: Run the full suite.** Run `cd D:/projects/sennit && npm test && npm run typecheck`. Expected: PASS. Then close the ticket and commit with the message `chore: tune the subagent panel and close the flooding ticket`.
