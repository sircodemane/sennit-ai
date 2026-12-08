# Small tickets batch, 2026-12-08: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close seven open tickets: drop the send menu, Esc stops, history only from an empty box, sidebar buttons and project rename/delete, thoughts shown inline, prompt suggestions.

**Architecture:** Each ticket is one task and one commit (sidebar buttons and project rename/delete share one task, as that ticket asks). Message box work stays in `web/src/components/Composer.tsx`. The two launch settings add one `launch` object to `Settings`, read by the session manager when it starts Claude.

**Tech Stack:** TypeScript, Node server, React + Vite page, Vitest (+ jsdom, Testing Library).

**Spec:** the tickets themselves, each the design for its task:
`docs/tickets/2026-12-07-drop-send-menu.md`, `docs/tickets/2026-12-08-esc-stops-the-turn.md`, `docs/tickets/2026-12-08-history-only-from-empty-box.md`, `docs/tickets/2026-12-07-sidebar-buttons-look-like-buttons.md`, `docs/tickets/2026-12-07-rename-and-delete-projects.md`, `docs/tickets/2026-12-07-show-thinking-inline.md`, `docs/tickets/2026-12-07-prompt-suggestions.md`.

## Global Constraints

- Run single test files with `npx vitest run <file>` (several files in one command can fail to load); the full suite with `npm test`; types with `npm run typecheck`.
- Never `npm run build`: `dist/` is the user's live copy.
- Each task closes its ticket(s) in its own commit: `status: done`, `closed: 2026-12-08, <the commit's subject line>` (a commit cannot name its own hash; see `docs/tickets/README.md`).
- UI copy is plain words; accessible names of existing controls stay the same unless a ticket says otherwise.
- Visual changes are checked in a headless browser with a scratch `SENNIT_HOME` (harness in `%TEMP%\sennit-shot`), never against `~/.sennit`.
- Shell-scripted edits mangle backslashes; use the Edit tool for anything with escapes.

## Review Focus

1. **Esc and history during IME composition.** Esc cancels a composition; it must not also stop the turn. Covered in Task 2's guard test.
2. **Esc held down.** Key repeat must send one interrupt, not many. Task 2 tests a second Esc while stopping.
3. **Deleting a project while one of its sessions is selected.** The page must fall back to its empty state, not a dangling selection. Task 4 tests this.
4. **A thought arriving empty first and with text later under the same id.** It must appear once. Task 5 tests this.
5. **A stale suggestion.** A suggestion from an earlier turn must not show once a new message is sent or a turn is running. Task 6 tests `currentSuggestion` with a later `user.message` and a later `state: running`.

---

### Task 1: Drop the ⋯ send menu

**Files:**
- Modify: `web/src/components/Composer.tsx` (delete `SendMenu`, lines 47-92, and its use at line 199; `send()` keeps its `mode` parameter but the page only passes `'next'`)
- Modify: `web/src/components/Composer.module.css` (delete `.menu` and `.popover` rules if nothing else uses them)
- Modify: `docs/manual-checks.md` (drop checks #9 and #10; "Cancel a queued message" uses plain Send)
- Test: `web/src/components/Composer.test.tsx` (replace the test at line 232)
- Close: `docs/tickets/2026-12-07-drop-send-menu.md`

**Interfaces:** Produces nothing new. The server's `now` and `later` modes and their tests stay (user decision).

- [ ] **Step 1:** Replace the test "menu: Interrupt and send posts now…" with `it('has no send menu, idle or while a turn runs')`: render idle, `expect(screen.queryByRole('button', { name: 'More send options' })).toBeNull()`; render `state: 'working'`, same.
- [ ] **Step 2:** `npx vitest run web/src/components/Composer.test.tsx` → the new test fails (the button exists).
- [ ] **Step 3:** Delete `SendMenu` and its render; delete unused CSS and imports (`useEffect` if unused).
- [ ] **Step 4:** Run the file → passes. Update `docs/manual-checks.md` and close the ticket.
- [ ] **Step 5:** Commit `feat: remove the send menu; Send and Stop cover it`.

### Task 2: Esc in the message box stops the turn

**Files:**
- Modify: `web/src/components/Composer.tsx` (`onKeyDown`, Stop button's `title`)
- Test: `web/src/components/Composer.test.tsx`
- Close: `docs/tickets/2026-12-08-esc-stops-the-turn.md`

**Interfaces:** Consumes `stop()` (`Composer.tsx:135`). Esc acts only when Stop is showing: `state === 'working' || state === 'needs_you'`.

- [ ] **Step 1:** Tests:
  - `it('Esc stops a running turn once')`: `show({ state: 'working' })`, focus the box, `userEvent.keyboard('{Escape}')`, then `{Escape}` again before the post resolves (make `mockPost` return a pending promise for this test); `expect(mockPost).toHaveBeenCalledTimes(1)`; `expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/interrupt')`.
  - `it('Esc with no turn running does nothing and keeps the text')`: idle, type `hello`, Esc → no post, value `hello`.
  - `it('Esc during an IME composition does not stop')`: `fireEvent.keyDown(box(), { key: 'Escape', isComposing: true })` with `state: 'working'` → no post.
  - `it('Stop says its shortcut')`: working → `screen.getByRole('button', { name: 'Stop' }).title === 'Stop (Esc)'`.
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** In `onKeyDown`, after the IME guard: `if (e.key === 'Escape') { if (running && !stopping) { e.preventDefault(); void stop() } return }`, where `running` is the existing Stop condition pulled into a `const`. Add `title="Stop (Esc)"` to Stop.
- [ ] **Step 4:** Run → pass.
- [ ] **Step 5:** Close ticket; commit `feat: Esc in the message box stops the turn`.

### Task 3: Up and Down recall history only from an empty box

**Files:**
- Modify: `web/src/components/Composer.tsx` (`Ui` type, `EMPTY`, `patchUi`'s delete check, `recall()`, `onKeyDown`, `send()`, the textarea's `onMouseDown`)
- Test: `web/src/components/Composer.test.tsx` (rewrite the `Composer message history` block)
- Close: `docs/tickets/2026-12-08-history-only-from-empty-box.md`

**Interfaces:** `Ui` becomes `{ text; sending; error; waking; browsing: boolean; recall: number | null }`; `stash` is removed everywhere. `browsing` is true from the first Up in an empty box until any key other than Up/Down (modifier keys alone excepted: `Shift`, `Control`, `Alt`, `Meta`) or a mouse down in the box. `recall` is the history index shown (null: the empty box at the end).

Rules for `recall(e)` (returns true when it handled the key):
- Up: if `!browsing` and `text !== ''` → false. Otherwise enter browsing; `pos = recall ?? history.length`; if `pos === 0` → true (stay, nothing older; still prevent default); else show `history[pos-1]`.
- Down: if `!browsing` → false. `next = (recall ?? history.length) + 1`; if `next >= history.length` → text `''`, `recall: null`, still browsing; else show `history[next]`.
- With no sent messages, Up does nothing and returns false.

- [ ] **Step 1:** Rewrite the history tests:
  - `it('Up in an empty box recalls newest first; Down goes forward and then to an empty box')`: two sent; Up → `second message` (cursor at end), Up → `first message`, Up → stays, Down → `second message`, Down → `''`, Up → `second message`.
  - `it('in a box with typed text, Up and Down never touch history')`: type `my draft`; Up, Down → value `my draft`.
  - `it('any other key ends browsing; then Up moves the cursor instead')`: Up → `second message`; `{ArrowLeft}`; Up → value still `second message`.
  - `it('typing ends browsing too')`: Up, type `!` → `second message!`; Up → unchanged.
  - `it('Shift alone does not end browsing')`: Up, `{Shift}`, Up → `first message`.
  - `it('a click in the box ends browsing')`: Up, `fireEvent.mouseDown(box())`, Up → unchanged.
  - `it('emptying the box makes Up recall again')`: Up, `{ArrowLeft}`, select-all + `{Backspace}`, Up → `second message`.
  - Keep, adjusted: "sending a recalled message sends it" (Up, Enter → posts `second message`, box empty, next Up → `second message`), "does nothing with no sent messages", "keeps the place in the history when switching sessions and back".
- [ ] **Step 2:** Run → new ones fail.
- [ ] **Step 3:** Implement per the Interfaces rules. In `onKeyDown`, before the Up/Down branch: if `browsing` and the key is not Up/Down/Shift/Control/Alt/Meta → `patchUi(id, { browsing: false, recall: null })` (keep the text). `onMouseDown` on the textarea does the same. `send()` success clears `browsing` and `recall`. Update the doc comments on `Ui` and `recall`.
- [ ] **Step 4:** Run the file, then `npm test` → pass.
- [ ] **Step 5:** Close ticket (and add a line under Notes of `2026-12-07-message-history.md` that this ticket replaced its first/last-line rule); commit `fix: Up and Down recall history only from an empty message box`.

### Task 4: Sidebar buttons, and rename and delete projects

**Files:**
- Modify: `web/src/ui/Button.tsx` (variant `'outline'`), `web/src/ui/Button.module.css` (`.outline`)
- Modify: `web/src/components/ProjectGroup.tsx` (outline New session with `+`; `⋯` menu with Rename and Delete), `web/src/components/AddProject.tsx` (outline Add project with `+`), `web/src/components/StreamList.module.css`
- Modify: `server/http/routes.ts` (`POST /api/projects/:id/rename`; `POST /api/projects/:id/remove` becomes `POST /api/projects/:id/delete` and deletes sessions and settings entries)
- Modify: `server/store/projects.ts` (`rename(id: string, name: string): Promise<ProjectInfo>`)
- Modify: `server/app.ts` or `server/sessions/manager.ts` (`deleteProject(id)`; see Step 3)
- Modify: any page code calling `/remove` (grep `projects/.*remove`)
- Test: `web/src/ui/ui.test.tsx`, `web/src/components/StreamList.test.tsx`, `server/http/routes.test.ts`, `server/store/projects.test.ts`, `server/app.test.ts`
- Close: `docs/tickets/2026-12-07-sidebar-buttons-look-like-buttons.md`, `docs/tickets/2026-12-07-rename-and-delete-projects.md`

**Interfaces:**
- `ButtonProps.variant`: `'primary' | 'quiet' | 'plain' | 'outline'`. `.outline`: `background: var(--surface); border: 1px solid var(--line); color: var(--text);` hover `border-color: var(--text-2)`; the base `.button` keeps padding, radius, weight; focus ring unchanged.
- Labels: `<span aria-hidden="true">+ </span>New session`, same for Add project; accessible names stay "New session", "Add project". Not stretched to the row's width.
- `ProjectStore.rename(id, name)`: trims; empty → throws `Error('A name cannot be empty')`; unknown id → throws; saves; returns the project.
- Routes: rename body `{ name }` → 200 project, broadcasts `projects`; empty name → 400; unknown id → 404. Delete: 404 for unknown id; otherwise, in order, `manager.remove(sessionId)` for each session with that `projectId`, then remove `settings.gates.projects[id]` and `settings.defaults[id]` and save and broadcast `settings`, then `projects.remove(id)` and broadcast `projects`.
- Page: project header gets `⋯` button `aria-label={`Menu for ${project.name}`}`, revealed on hover and `:focus-within` like the session row's. Menu: Rename (inline input `aria-label="Project name"`, Enter saves, Escape cancels, empty refused) and Delete (confirm text: `Delete project ${name}? Its ${n} sessions will be deleted too. Files in the folder are not touched, and Claude's own conversation history stays.`; with `n === 0` only `Delete project ${name}? Files in the folder are not touched.`; with `n === 1` "Its 1 session will be deleted too."). Yes posts `/api/projects/:id/delete`; No cancels.
- If the selected session belonged to the deleted project, the page's existing `session.removed` handling already clears the selection; the test confirms.

- [ ] **Step 1:** Server tests: `ProjectStore.rename` (renames and persists across `load`; empty refused); routes test for rename (200 + broadcast, 400, 404) and delete 404 (add to the unknown-id list near line 215); app test `deleting a project stops its sessions, closes their decisions and cleans its settings` using the fake Claude: one project with a running session and an open decision plus `gates.projects[id]` and `defaults[id]` set → after `POST /api/projects/:id/delete`, the session is gone (`session.removed` broadcast), the decision closed, both settings keys gone, project gone.
- [ ] **Step 2:** Run each → fail.
- [ ] **Step 3:** Implement the store method and routes. Put the delete orchestration in one function where the app's manager, settings writer and projects are all reachable (follow how `POST /api/settings` saves via `app.setSettings`).
- [ ] **Step 4:** Page tests: `Button variant="outline"` gets the outline class; New session and Add project have `data-variant="outline"` and their names; the project `⋯` menu offers Rename and Delete; Rename posts `{ name: 'New name' }` to `/api/projects/p1/rename`; Delete with two sessions shows "Its 2 sessions will be deleted too." and posts only after Yes; deleting the project of the selected session leaves `selectedSessionId` null once `session.removed` arrives.
- [ ] **Step 5:** Run → fail; implement page; run → pass; `npm test`.
- [ ] **Step 6:** Browser check: light and dark, all three accents, two projects with sessions; menu shows on hover and keyboard focus.
- [ ] **Step 7:** Close both tickets; commit `feat: outlined sidebar buttons; rename and delete projects`.

### Task 5: Thoughts shown in full, empty ones dropped, back-to-back folded; summaries setting

**Files:**
- Modify: `shared/types.ts` (`Settings.launch`)
- Modify: `server/store/settings.ts` (default, load merge, validation)
- Modify: `server/claude/connection.ts` (`ClaudeLaunch.thinkingSummaries?`, `claudeArgs`)
- Modify: `server/sessions/manager.ts:450-453` (pass the setting at launch)
- Modify: `web/src/timeline.ts` (skip empty, fold), `web/src/components/Item.tsx`, `web/src/components/Item.module.css`
- Modify: `web/src/components/SettingsPage.tsx` (checkbox in the Sessions section)
- Test: `server/store/settings.test.ts`, `server/claude/connection.test.ts`, `server/sessions/manager.test.ts`, `web/src/timeline.test.ts`, `web/src/components/Conversation.test.tsx`, `web/src/components/SettingsPage.test.tsx`
- Close: `docs/tickets/2026-12-07-show-thinking-inline.md`

**Interfaces:**
- `Settings.launch: { thinkingSummaries: boolean; promptSuggestions: boolean }`, default both `false`. Task 6 uses `promptSuggestions`; add both fields here. `loadSettings` merges `launch` like `notifications`; `validateSettings` fills missing `launch` from the default and rejects non-boolean values (`launch.thinkingSummaries must be true or false`).
- `ClaudeLaunch` gains `thinkingSummaries?: boolean; promptSuggestions?: boolean`. `claudeArgs` appends `'--settings', '{"showThinkingSummaries":true}'` when `thinkingSummaries` (Task 6 appends `'--prompt-suggestions'`).
- The manager reads `this.deps.settings().launch` at each launch (so a woken session picks up the current value).
- Timeline: an `assistant.thinking` with `text.trim() === ''` creates no item; if an item for that id exists, it is left alone; if it arrives later with text, the item is created then (in its first-appearance place is not required: place where the text arrives). After placement, a fold pass merges each run of adjacent `thinking` items in the top list and in every action's `children` into the first: `text = texts.join('\n\n')`.
- `Item` `thinking`: `<div className={styles.thought}><div className={styles.thoughtLabel}>Thought</div><Markdown text={item.text} /></div>`. CSS: muted colour, `border-left: 2px solid var(--line)`, `padding-left: var(--space-3)`, label 12px. The Skill text `<details>` gets its own classes (`.skillText`, `.skillTextBody`) carrying the old `.thinking`/`.thinkingText` rules.
- Settings page: checkbox "Show Claude's thinking summaries", with a muted line "Applies to sessions started or woken after the change."

- [ ] **Step 1:** Tests:
  - settings: default `launch` both false; load of a file without `launch` gives defaults; validate rejects `launch: { thinkingSummaries: 'yes' }`.
  - `claudeArgs({ ...base, thinkingSummaries: true })` contains `'--settings', '{"showThinkingSummaries":true}'`; without it, no `--settings`.
  - manager: with `launch.thinkingSummaries: true` in settings, the fake `start` receives `thinkingSummaries: true`.
  - timeline: empty and whitespace-only thinking add no item; text adds one; same id empty then text → one item with the text; thinking, empty thinking, thinking → one item `'a\n\nb'`; thinking, tool call, thinking → two items; two thoughts as children of one action fold.
  - Conversation: replace "collapses thinking until opened" (line 185) with `it('shows thinking text without a click, labelled Thought')`.
  - SettingsPage: the checkbox saves `launch.thinkingSummaries: true`.
- [ ] **Step 2:** Run each → fail.
- [ ] **Step 3:** Implement server side, then page side.
- [ ] **Step 4:** Run each, then `npm test` and `npm run typecheck` → pass.
- [ ] **Step 5:** Browser check: a session log with thoughts between tool rows, light and dark; Skill text still collapsed and unchanged.
- [ ] **Step 6:** Close ticket; commit `feat: show Claude's thoughts in full, drop empty ones, fold back-to-back ones`.

### Task 6: Prompt suggestions

**Files:**
- Modify: `shared/types.ts` (`NormalizedEvent` gains `{ type: 'suggestion'; text: string }`)
- Modify: `server/claude/translate.ts` (`translate()` case `'prompt_suggestion'`)
- Modify: `server/claude/connection.ts` (`claudeArgs`), `server/sessions/manager.ts` (pass `promptSuggestions`)
- Create: `web/src/suggestion.ts` (`currentSuggestion`)
- Modify: `web/src/components/Composer.tsx`, `web/src/components/SettingsPage.tsx`
- Test: `server/claude/translate.test.ts`, `server/claude/connection.test.ts`, `server/sessions/manager.test.ts`, `web/src/suggestion.test.ts`, `web/src/components/Composer.test.tsx`, `web/src/components/SettingsPage.test.tsx`
- Close: `docs/tickets/2026-12-07-prompt-suggestions.md`

**Interfaces:**
- Consumes `Settings.launch.promptSuggestions` and `ClaudeLaunch.promptSuggestions` (Task 5).
- `translateFrame({ type: 'prompt_suggestion', suggestion: 'open the file' })` → `[{ type: 'suggestion', text: 'open the file' }]`; empty or non-string `suggestion` → `[]`. Text goes through `sanitizeText`.
- `currentSuggestion(events: EventEnvelope[]): string | null` — the text of the last `suggestion` event, or null when there is none or when a `user.message`, or a `state` event with `state: 'running'`, comes after it.
- Composer: when `text === ''`, not browsing, the session is not `working`/`needs_you`, and `currentSuggestion(events)` is non-null, the textarea `placeholder` is the suggestion (muted by the existing placeholder style). Tab or ArrowRight (no modifiers) in that state puts the suggestion in the box as real text (cursor at end) and prevents default; otherwise both keys behave normally. `aria-describedby` is not needed; the placeholder is read by screen readers.
- Settings page: checkbox "Suggest my next message" with the muted line "Each suggestion is an extra small request on your account. Applies to sessions started or woken after the change."

- [ ] **Step 1:** Tests:
  - translate: the frame from FINDINGS #23 (`{"type":"prompt_suggestion","suggestion":"open the probe-skill SKILL.md","uuid":"u","session_id":"s"}`) → suggestion event; `suggestion: ''` → `[]`.
  - `claudeArgs({ ...base, promptSuggestions: true })` contains `'--prompt-suggestions'`; without it, not.
  - manager passes `promptSuggestions: true` when the setting is on.
  - `currentSuggestion`: none → null; one → its text; followed by `user.message` → null; followed by `state: running` → null; two suggestions → the later.
  - Composer: idle session whose events end with a suggestion shows it as the placeholder; Tab fills the box; ArrowRight fills the box; with `state: 'working'` the placeholder is the normal one; with text typed, Tab does not replace it.
  - SettingsPage: the checkbox saves `launch.promptSuggestions: true`.
- [ ] **Step 2:** Run each → fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run each; `npm test`; `npm run typecheck` → pass.
- [ ] **Step 5:** Browser check: placeholder suggestion legible and muted in light and dark.
- [ ] **Step 6:** Close ticket; commit `feat: offer Claude's suggested next message, behind a setting`.

### Finish

- [ ] Whole-branch review by a fresh reviewer; fix what it finds.
- [ ] `npm test`, `npm run typecheck` → pass; merge the branch to `main` (fast-forward); do not build.
