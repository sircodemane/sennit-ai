# Stream replies as written: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude's top-level reply text appears in the conversation as it is written, as formatted Markdown, and the finished reply replaces it with no jump (issue #3).

**Architecture:** The connection launches Claude with `--include-partial-messages` and feeds every top-level frame to a `DraftTracker`, which reports the text block being written (or `null` when it ends). The session manager throttles those reports per session (`DraftThrottle`, 50 ms) and broadcasts an unlogged `session.draft` server event; the snapshot carries current drafts. The page keeps `drafts` per session in its store, shows the draft as the last timeline row under the same key the finished text item will get, and drops it in the same store update that adds the finished text.

**Tech Stack:** Node + TypeScript server, React + Zustand page, `@tanstack/react-virtual`, `react-markdown`, vitest, the scriptable fake Claude (`test/fake-claude/fake-claude.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-14-stream-replies-design.md`. Protocol facts: `spikes/stream-json/FINDINGS.md` row 25.

## Global Constraints

- Charters: `typescript-code` (relative imports with extensions, erasable syntax only, type-only imports, tests beside the file), `verification` (typecheck + full test before done, build before PR, no timing-dependent tests: inject timers; browser check for the UI; list affected manual-checks rows in the PR).
- Throttle interval: 50 ms per session, leading and trailing (first update goes at once, later ones at most every 50 ms, always the latest text).
- `stream_event` frames never become logged events; `events.jsonl` gains nothing per delta.
- `raw.jsonl` skips `stream_event` frames whose `event.type` is `content_block_delta`; every other frame is still written.
- Only top-level frames (no `parent_tool_use_id`) make drafts.
- Footer copy: "Writing…". Priority: "Waiting for you", then "Running <tool>", then "Writing…", then "Thinking…".
- `translateFrame` stays a pure function of one frame.
- On Windows, run single test files from `D:\…` (upper-case drive).

## Review Focus

1. **A burst reply** (all deltas in one millisecond, FINDINGS row 25): one leading broadcast, then the full text before the handover; the finished text is correct and no stale draft follows the `null`. Pinned in Task 3 (`flush sends the held draft`) and Task 4 (`the last draft before the handover holds the whole text`).
2. **Interrupt mid-reply:** the partial `assistant` frame arrives and replaces the draft; nothing lingers after `turn.done`. Pinned in Task 4 (`an interrupted reply leaves no draft`).
3. **Text, tool call, more text** (second text in a new message): the first finished text stays, a new draft starts under a new key. Pinned in Task 1 (`a new message starts a new draft`) and Task 6 (`draftItem keys a second message's text apart`).
4. **A session removed or Claude exiting mid-draft:** the timer is cancelled and the page drops the draft. Pinned in Task 4 (`exit clears the draft`) and Task 5 (`session.removed drops its draft`).
5. **A reload mid-reply:** the snapshot carries the draft and the page shows it. Pinned in Task 4 (`drafts() lists current drafts`) and Task 5 (`snapshot sets drafts`).

---

### Task 1: Shared types and `DraftTracker`

**Files:**
- Modify: `shared/types.ts`
- Create: `server/claude/draft.ts`
- Test: `server/claude/draft.test.ts`

**Interfaces:**
- Produces:
  - `export type Draft = { messageId: string; index: number; text: string }` in `shared/types.ts`.
  - `ServerEvent` gains `| { type: 'session.draft'; sessionId: string; draft: Draft | null }`.
  - `Snapshot` gains `drafts: Record<string, Draft>` (required; add `drafts: {}` to every `Snapshot` literal typecheck flags, in tests and fixtures).
  - `assistant.text` event gains `messageId?: string`.
  - `export class DraftTracker { onFrame(frame: Record<string, any>): Draft | null | undefined; get current(): Draft | null }` in `server/claude/draft.ts`. Returns a new `Draft` object on change, `null` when a draft it had ends, `undefined` when nothing changed.

Rules for `onFrame` (frames with a string `parent_tool_use_id` always give `undefined`):
- `stream_event` / `content_block_start` with `content_block.type === 'text'`: start a draft `{ messageId: frame.api_message_id, index: event.index, text: content_block.text ?? '' }`. Return it only if its text is non-empty, else `undefined` (but keep it as current).
- `stream_event` / `content_block_delta` with `delta.type === 'text_delta'`, same `api_message_id` and `index` as current: append `delta.text`, return the new draft.
- `stream_event` / `content_block_stop` with the current `index` and `api_message_id`: clear.
- `assistant` whose `message.id` equals the current `messageId` and whose content has a `text` block: clear.
- `result`, or `system` / `session_state_changed` with `state: 'idle'`: clear.
- Clearing returns `null` only if a non-empty draft had been returned since the last clear; otherwise `undefined`.
- Everything else (thinking, signature, `input_json_delta`, `message_delta`, other frames): `undefined`.

- [ ] **Step 1: Write the failing tests** in `server/claude/draft.test.ts`, with a helper `ev(event, extra?)` building `{ type: 'stream_event', event, api_message_id: 'm1', parent_tool_use_id: null, ...extra }`:
  - `starts a draft on a text block and grows it on each text delta`: start (index 1, text ''), returns `undefined`; delta 'Hel' returns `{ messageId: 'm1', index: 1, text: 'Hel' }`; delta 'lo' returns `text: 'Hello'`; `current` equals the last.
  - `ignores thinking, tool input and subagent frames`: a `thinking_delta`, an `input_json_delta` and a text delta with `parent_tool_use_id: 'toolu_1'` each return `undefined` and `current` stays `null`.
  - `clears on the finished assistant frame of the same message`: after a delta, `onFrame({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Hello' }] }, parent_tool_use_id: null })` returns `null`; a later `content_block_stop` returns `undefined`.
  - `clears on content_block_stop, result and idle` (three cases, each after one delta, each `null`).
  - `a new message starts a new draft`: draft in `m1`, clear, then start + delta in `m2` returns `{ messageId: 'm2', index: 0, text: … }`.
  - `returns a new object on every change` (`not.toBe` the previous).

- [ ] **Step 2: Run** `cd D:/projects/sennit/.claude/worktrees/stream-3 && npx vitest run server/claude/draft.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Add the types and implement `DraftTracker`** per the rules above.
- [ ] **Step 4: Run** the same command, then `npm run typecheck`. Expected: PASS (fix every `Snapshot` literal typecheck reports by adding `drafts: {}`).
- [ ] **Step 5: Commit** `feat(stream): track the reply text being written` (paths: the three files plus any fixture touched).

### Task 2: Connection: flag, `onDraft`, `messageId`, raw-log filter

**Files:**
- Modify: `server/claude/connection.ts`, `server/claude/translate.ts`
- Test: `server/claude/connection.test.ts`, `server/claude/translate.test.ts`
- Create: `test/scenarios/stream.json`

**Interfaces:**
- Consumes: `DraftTracker`, `Draft` (Task 1).
- Produces: connection `Deps` gains `onDraft?(draft: Draft | null): void`. Launch args gain `'--include-partial-messages'` right after `'--verbose'`. `assistant.text` events carry `messageId` from `message.id` when it is a string.
- Order in `onLine` (default branch): emit the translated events first, then call `tracker.onFrame(frame)` and pass any non-`undefined` result to `onDraft`. So `null` always follows the finished `assistant.text`.
- `onRaw('in', frame)` is skipped when `frame.type === 'stream_event' && frame.event?.type === 'content_block_delta'`.

`test/scenarios/stream.json` (modelled on `turn.json`, `claude_code_version` 2.1.339): expect user; `running`; `stream_event` `message_start` (id `msg_1`); `content_block_start` index 0 text ''; three `text_delta`s "Hel", "lo ", "world"; the `assistant` frame `{ message: { id: 'msg_1', content: [{ type: 'text', text: 'Hello world' }] }, parent_tool_use_id: null }`; `content_block_stop` index 0; `message_delta`; `message_stop`; `result` success; `idle`. Every `stream_event` has `api_message_id: 'msg_1'` and `parent_tool_use_id: null`.

- [ ] **Step 1: Write the failing tests:**
  - translate.test: `assistant text carries the API message id` (`message.id: 'msg_1'` gives `messageId: 'msg_1'`; no id gives no `messageId` key).
  - translate.test: `a stream_event translates to nothing`.
  - connection.test: update the launch-args expectation to include `'--include-partial-messages'`.
  - connection.test, `stream.json`: `reports the growing draft, then null after the finished text`. Collect `onEvent` and `onDraft` calls into one ordered list; expect draft texts `['Hel', 'Hello ', 'Hello world']`, then the `assistant.text` event (`text: 'Hello world', messageId: 'msg_1'`), then `null`.
  - connection.test, `stream.json`: `does not write text deltas to the raw log` (`onRaw` saw `message_start`, `content_block_start`, `content_block_stop`, and no `content_block_delta`).
- [ ] **Step 2: Run** `npx vitest run server/claude/translate.test.ts server/claude/connection.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the flag, `messageId`, the tracker call in `onLine` and the raw filter.
- [ ] **Step 4: Run** the same tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): ask Claude for partial messages and report the draft`.

### Task 3: `DraftThrottle`

**Files:**
- Create: `server/sessions/draft-throttle.ts`
- Test: `server/sessions/draft-throttle.test.ts`

**Interfaces:**
- Consumes: `Draft` (Task 1).
- Produces:
  ```ts
  export type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
  export class DraftThrottle {
    constructor(send: (draft: Draft | null) => void, intervalMs?: number /* 50 */, timers?: Timers /* setTimeout/clearTimeout */)
    update(draft: Draft): void  // leading send when no window is open; otherwise hold it for the window's end
    flush(): void               // send a held draft now and close the window
    clear(): void               // drop any held draft, cancel the timer, send null if a draft was sent since the last clear
    get current(): Draft | null // latest draft given to update(), null after clear()
  }
  ```
  A window opens at each send and lasts `intervalMs`; at its end a held draft is sent (opening a new window) or nothing happens.

- [ ] **Step 1: Write the failing tests** with a hand-rolled fake `Timers` (a list of pending callbacks and a `fire()`), no real waiting:
  - `sends the first draft at once`.
  - `holds later drafts and sends only the latest when the window ends` (three updates in a window: one send at once, one more at `fire()` with the third text).
  - `flush sends the held draft now and cancels the timer`.
  - `clear sends null once, cancels the timer, and never sends the held draft afterwards`.
  - `clear sends nothing when nothing was sent`.
  - `current is the latest draft, null after clear`.
- [ ] **Step 2: Run** `npx vitest run server/sessions/draft-throttle.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): throttle draft updates per session`.

### Task 4: Manager and snapshot

**Files:**
- Modify: `server/sessions/manager.ts`, `server/app.ts` (snapshot builder, near `pluginAsks: pluginAsks.list()`)
- Test: `server/sessions/manager.test.ts`
- Create: `test/scenarios/stream-interrupt.json`, `test/scenarios/stream-hold.json`

**Interfaces:**
- Consumes: `onDraft` (Task 2), `DraftThrottle` (Task 3), `stream.json`.
- Produces: `SessionManager.drafts(): Record<string, Draft>` (sessions with a current draft only). Each `Session` holds a `draft: DraftThrottle` whose `send` broadcasts `{ type: 'session.draft', sessionId, draft }` unless the session is removed.
- Wiring: `onDraft: (d) => d ? s.draft.update(d) : s.draft.clear()` in `launch`. In `onEvent`, before `record`: an `assistant.text` with `messageId` equal to `s.draft.current?.messageId` calls `s.draft.flush()`. `onExit` and `remove` call `s.draft.clear()`.
- `stream-interrupt.json`: like `stream.json` up to two deltas, then `{ expect: 'interrupt' }`, the partial `assistant` frame (text = the two deltas joined), a `user` "[Request interrupted by user]" frame, `content_block_stop`, `message_stop`, `result` `error_during_execution`, `idle`.

- [ ] **Step 1: Write the failing tests** (real fake Claude, assertions on the broadcast list, no timing assertions):
  - `broadcasts the draft unlogged and clears it after the finished text`: with `stream.json`, wait for `turn.done`; `session.draft` events exist; none are in `h.manager.events(id)`; the last non-null draft broadcast before the `assistant.text` `session.event` has text `'Hello world'`; a `session.draft` with `draft: null` comes after that `session.event`.
  - `the last draft before the handover holds the whole text` (covered by the assertion above; name the test for Review Focus 1).
  - `an interrupted reply leaves no draft`: with `stream-interrupt.json`, interrupt once the first `session.draft` arrives; after `turn.done`, `h.manager.drafts()` is `{}` and the last `session.draft` is `null`.
  - `drafts() lists current drafts`: `stream-hold.json` (as `stream.json`, but `{ expect: "user" }` right after the three deltas, so the draft stays open); `drafts()` returns `{ [id]: { messageId: 'msg_1', index: 0, text: 'Hello world' } }` (wait until it does).
  - `exit clears the draft`: `stream-hold.json`, then stop the session; a `null` draft is broadcast and `drafts()` is `{}`.
- [ ] **Step 2: Run** `npx vitest run server/sessions/manager.test.ts -t draft`. Expected: FAIL.
- [ ] **Step 3: Implement** the wiring and add `drafts: manager.drafts()` to the snapshot in `server/app.ts`.
- [ ] **Step 4: Run** the same, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): broadcast session drafts and include them in the snapshot`.

### Task 5: Page store

**Files:**
- Modify: `web/src/store.ts`
- Test: `web/src/store.test.ts`

**Interfaces:**
- Consumes: `Draft`, `session.draft`, `Snapshot.drafts`, `assistant.text.messageId` (Task 1).
- Produces: `State.drafts: Record<string, Draft>` (initial `{}`).
- `snapshot`: `drafts: e.snapshot.drafts`.
- `session.draft`: set, or remove when `null`.
- `session.event`: if the event is `assistant.text` with `messageId` equal to the session's draft `messageId`, remove that draft in the same update, whether or not the conversation is loaded (the existing early return for unloaded conversations must not skip this).
- `session.removed`: remove its draft.

- [ ] **Step 1: Write the failing tests:** `snapshot sets drafts`; `session.draft sets and null removes`; `the finished text removes the matching draft in the same update` (state after one `applyServerEvent` has the text event and no draft); `a finished text from another message leaves the draft`; `the finished text removes the draft even when the conversation isn't loaded`; `session.removed drops its draft`.
- [ ] **Step 2: Run** `npx vitest run web/src/store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): keep each session's draft on the page`.

### Task 6: The draft row

**Files:**
- Modify: `web/src/timeline.ts`, `web/src/components/Conversation.tsx`, `web/src/components/Item.tsx`
- Create: `web/src/closeFence.ts`
- Test: `web/src/timeline.test.ts`, `web/src/closeFence.test.ts`, `web/src/components/Conversation.test.tsx`

**Interfaces:**
- Consumes: `State.drafts` (Task 5).
- Produces:
  - The `text` timeline item gains `key?: string` and `draft?: true`. In `buildTimeline`, a top-level `assistant.text` with `messageId` gets `key: \`msg:${messageId}:${n}\``, where `n` counts earlier top-level text items with that `messageId`.
  - `export function draftItem(items: TimelineItem[], draft: Draft): TimelineItem` in `timeline.ts`: `{ kind: 'text', id: 'draft', key: \`msg:${draft.messageId}:${n}\`, text: draft.text, draft: true }`, with `n` counted over `items` the same way. So the draft and the text that replaces it share a key.
  - `Conversation.tsx`'s `itemKey` uses `it.key ?? it.id` for keyed items. The timeline `useMemo` stays keyed on `events`; a second `useMemo` appends `draftItem(items, draft)` when the selected session has a draft, so a draft update never rebuilds the timeline.
  - `export function closeOpenFence(text: string): string` in `web/src/closeFence.ts`: if the text has an odd number of fence-opening lines (a line starting with up to three spaces and then ``` or ~~~), append a newline and the matching fence. Otherwise return the text unchanged.
  - `Item.tsx`: a `text` item with `draft` renders `<Markdown text={closeOpenFence(item.text)} />`, otherwise as now.
  - Stick-to-bottom: the existing layout effect depends on `[items, total]`; it now sees the draft-appended list, so a growing draft keeps a stuck view at the bottom. Nothing else changes.

- [ ] **Step 1: Write the failing tests:**
  - timeline.test: `keys a finished text by its message`; `draftItem shares the key of the text that will replace it` (items from `[text m1]`; a draft in `m1` gets `msg:m1:1`; after adding a second `m1` text, that text's key is `msg:m1:1`); `draftItem keys a second message's text apart` (m2 gets `msg:m2:0`); `a subagent's text gets no key`.
  - closeFence.test: `closes an open backtick fence`; `closes an open tilde fence`; `leaves a closed fence alone`; `leaves text without fences alone`.
  - Conversation.test: `shows the draft as the last row and replaces it with the finished text` (store with events and a draft: the draft text is shown; apply the matching `assistant.text` `session.event`: the text is shown once and no draft row remains); `renders an open code fence in a draft as a code block` (a `pre` exists).
- [ ] **Step 2: Run** `npx vitest run web/src/timeline.test.ts web/src/closeFence.test.ts web/src/components/Conversation.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): show the reply as it is written`.

### Task 7: "Writing…" in the footer

**Files:**
- Modify: `web/src/activity.ts`, `web/src/components/TurnFooter.tsx`
- Test: `web/src/activity.test.ts`, `web/src/components/Conversation.test.tsx` (where the footer tests live today; check with `grep -n Thinking web/src/components/*.test.tsx`)

**Interfaces:**
- Consumes: `State.drafts` (Task 5).
- Produces: `TurnActivity` gains `| { kind: 'writing' }`. `turnActivity(events, openDecisions, writing = false)`: priority waiting, tool, writing, thinking. `TurnFooter` passes `writing` = the session has a draft, and shows "Writing…" (with the spinner) for it.

- [ ] **Step 1: Write the failing tests:** activity.test `is writing while a draft exists and no tool runs`; `a running tool outranks writing`; `waiting outranks writing`. Footer test: `says Writing… while a draft exists`.
- [ ] **Step 2: Run** `npx vitest run web/src/activity.test.ts` and the footer test file. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(stream): say Writing… while the reply is written`.

### Task 8: Manual checks, browser check, full verification

**Files:**
- Modify: `docs/manual-checks.md`

- [ ] **Step 1: Add a manual-checks row** "Stream a reply as it is written (#3)", in the file's existing format: on the real CLI, ask for a long reply with a code block and a table; text grows formatted, the finished reply takes its place with no jump, the footer says "Writing…"; Stop mid-reply leaves the partial reply and no draft; reload mid-reply shows the draft so far; a reply after a tool call streams as a new row.
- [ ] **Step 2: Browser check** (verification charter rule 6): build the web app into a temp folder; launch with a fake Claude running a scenario like `stream.json` that `sleep`s ~300 ms between deltas; take screenshots mid-draft and after the handover, and compare the row's position and height in both (`eval:` the row's `getBoundingClientRect()`); reload mid-draft and screenshot again.
- [ ] **Step 3: Run** `npm run typecheck`, `npm test`, `npm run build`. Expected: all pass.
- [ ] **Step 4: Commit** `docs: manual check for streamed replies`.
