# Change a session's settings mid-session: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The session header shows model, effort and permission mode as chips. Each opens a menu that changes that setting for this session, live (mid-turn included), saved on the session, with a line in the conversation. The mode follows Claude's own reports.

**Architecture:** `ClaudeConnection` gains three control requests: `set_model`, `apply_flag_settings {effortLevel}` and `set_permission_mode`. `translate` turns `system/status` mode reports into an event. `SessionManager.changeSettings` applies changes one field at a time, saves each on success, and records a `settings.changed` event. It also follows Claude's mode reports and reconciles changes made while a launch was in flight. One route exposes it. The web builds a timeline line from the event and puts three chips with menus in the header.

**Tech Stack:** TypeScript (Node type stripping), React 19, vitest, the fake Claude in `test/fake-claude/`.

**Spec:** `docs/superpowers/specs/2026-12-14-change-session-settings-design.md` (read it first). Protocol facts: `spikes/stream-json/FINDINGS.md` row 24.

**Worktree:** `D:/projects/sennit/.claude/worktrees/settings-7`, branch `feat/7-session-settings`. Never work in `D:/projects/sennit`: the person's live Sennit runs from it. Run single vitest files from the worktree with an upper-case `D:` (verification charter rule 3).

## Global Constraints

-   Follow `docs/charters/typescript-code/CHARTER.md`: relative imports carry their extension, erasable syntax only, type-only imports, tests beside the file.
-   `bypassPermissions` is never offered and never accepted (`PERMISSION_MODES` excludes it).
-   A change never touches the project's defaults (`settings.defaults`), unlike `create`.
-   Never stop or restart a turn to apply a change.
-   Line wording (exact):
    -   you, model: `Model changed to <model label>`. With an effort reset: `Model changed to <model label>; effort reset to the model's default`.
    -   you, effort: `Effort changed to <level>`, or `Effort changed to the model's default` for none.
    -   you, mode: `Permission mode changed to <PERMISSION_MODE_INFO label>`.
    -   Claude, mode: `Claude switched to <PERMISSION_MODE_INFO label>`.
-   The menu's mode section ends with `Sennit's gates still ask in every mode.`
-   No timing-dependent tests: wait on signals, never on fixed sleeps or raised timeouts (verification rule 4).

## Review Focus

-   **Mode report arriving while a mode change is in flight.** Claude can send `system/status` before its control response. That report must not record a false "Claude switched to …" line, or overwrite the change. Tested in Task 2.
-   **A change made while the session is launching.** The launch has already read its flags, so the manager must send the difference once Claude is ready. Claude's first `system/init` must then not undo the change. Tested in Task 2.
-   **Two quick changes to one session** (the person clicks twice) apply in order, and the second sees the first's result. Tested in Task 2.
-   **The model chip shows the alias the person chose,** never Claude's resolved id from `set_model` or `system/init`. Tested in Task 2 (meta keeps the alias) and Task 5 (chip label).
-   **A session whose process has crashed** (`s.conn` gone, not asleep): treat it like asleep. Save the change, and the next wake uses it. Tested in Task 2.

---

### Task 1: Connection controls and mode reports

**Files:**
- Modify: `shared/types.ts` (the `NormalizedEvent` union; `SessionSettingsChange`)
- Modify: `server/claude/connection.ts` (beside `interrupt` / `stopTask`)
- Modify: `server/claude/translate.ts` (`translateSystem`, case `'status'`)
- Test: `server/claude/connection.test.ts`, `server/claude/translate.test.ts`

**Interfaces:**
- Produces, in `shared/types.ts`:
  - `export type SessionSettingsChange = { model?: string; effort?: string | null; permissionMode?: PermissionMode }`. `effort: null` means the model's default.
  - The `NormalizedEvent` union gains:
    - `{ type: 'mode'; permissionMode: string }`, Claude's report from `system/status`.
    - `{ type: 'settings.changed'; by: 'you' | 'claude'; setting: 'model' | 'effort' | 'permissionMode'; value: string | null; effortReset?: true }`. One event per field. `value` is the alias for model, the level or `null` for effort, and the mode for permissionMode.
- Produces, on `ClaudeConnection`:
  - `setModel(model: string): Promise<string | undefined>`: sends `{subtype:'set_model', model}` and resolves the reply's `model` (the resolved id).
  - `setEffort(effort: string | null): Promise<void>`: sends `{subtype:'apply_flag_settings', settings:{effortLevel: effort}}`.
  - `setPermissionMode(mode: PermissionMode): Promise<string>`: sends `{subtype:'set_permission_mode', mode}`. Resolves the reply's `mode`, or the argument if the reply has none.
  - Each calls `assertRunning()` first. A refusal rejects with Claude's error text, through the existing `request()` path.

- [ ] **Step 1: Write the failing tests.** In `translate.test.ts`:
  - `{type:'system', subtype:'status', status:null, permissionMode:'acceptEdits'}` → `[{type:'mode', permissionMode:'acceptEdits'}]`.
  - A `status` frame with `status:'compacting'` and no `permissionMode` still gives only the compacting notice.

  In `connection.test.ts`, with the fake Claude and `controlReplies`, mirroring the `interrupt resolves on the reply…` test:
  - `setModel('sonnet')` writes `{subtype:'set_model', model:'sonnet'}` and resolves `'claude-sonnet-5-5'` (reply `{model:'claude-sonnet-5-5'}`).
  - `setEffort('high')` writes `settings: {effortLevel:'high'}`, and `setEffort(null)` writes `effortLevel: null`.
  - `setPermissionMode('plan')` resolves `'plan'`.
  - With `"set_permission_mode!error": "Cannot set permission mode"`, the call rejects with that text.
- [ ] **Step 2: Run them.** Run: `npx vitest run server/claude/translate.test.ts server/claude/connection.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the types, the three methods, and the `status` case. When `permissionMode` is a string, return the `mode` event as well as any notice.
- [ ] **Step 4: Run them.** Same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(claude): change model, effort and permission mode on a live process`.

### Task 2: Manager applies changes and follows Claude's mode

**Files:**
- Modify: `server/sessions/manager.ts`
- Test: `server/sessions/manager.test.ts`

**Interfaces:**
- Consumes: Task 1's connection methods and events.
- Produces:
  - `SessionManager.changeSettings(id: string, change: SessionSettingsChange): Promise<SessionSummary>`.
  - `export class SettingsRefused extends Error { constructor(readonly setting: 'model' | 'effort' | 'permissionMode', reason: string) }`, with message `Claude refused the <model|effort|permission mode> change: <reason>`.

Behaviour (spec, "Calls made by Claude"):
- Validate as `create` does. A model must be a non-empty string. A mode must be in `PERMISSION_MODES`. Effort must be a string or `null`. Otherwise throw a plain `Error`.
- Changes to one session run one at a time, on a per-session promise chain (new `Session` field `settingsChain: Promise<unknown>`).
- Fields apply in order: model, effort, permissionMode. Skip a field equal to the stored value. For each:
  - **Running** (`s.conn` set, not stopping, not starting): send the live request. On success, `persist` it to meta and record `settings.changed {by:'you'}`. On rejection, throw `SettingsRefused`; fields already applied stay applied.
  - **Not running** (asleep, crashed or starting): `persist` and record the event. No request.
- Model: meta keeps the alias passed in, never `setModel`'s resolved id.
- Effort reset: after a model change, look up the new model in `this.deps.settings().cache.models`. If it has `supportedEffortLevels`, the session has an effort, and the list doesn't include it: send `setEffort(null)` when running, set meta `effort` to `undefined`, and put `effortReset: true` on the model's event. Do nothing when the levels are unknown.
- Mode follows Claude: on a `session.info` or `mode` event whose `permissionMode` is one of `PERMISSION_MODES` and differs from meta, `persist` it and record `settings.changed {by:'claude', setting:'permissionMode'}`. Ignore reports while a mode request is in flight (new `Session` field `modeInFlight: boolean`). Ignore `bypassPermissions` and unknown modes.
- Launch reconciliation: `launch` remembers the `{model, effort, permissionMode}` it started with. Right after `s.conn = conn`, and before `flush`, it compares them with the current meta and sends a live request for each difference. Use the same per-session chain, and set `modeInFlight` while a mode request is out, so the first `system/init` (still reporting the launch mode) isn't followed. Record no second event: the change was already recorded.
- Every path ends with `this.publish(s)` and returns `this.summary(s)`.

- [ ] **Step 1: Write the failing tests** (fake Claude with `controlReplies`; read the transcript for what was written):
  - `changes an idle session's model live, keeps the alias, and records the change`. After `changeSettings(id, {model:'sonnet'})`, the transcript has `set_model` with `model:'sonnet'`, the summary's `model` is `'sonnet'` even though the reply was `claude-sonnet-5-5`, and the log has `settings.changed {by:'you', setting:'model', value:'sonnet'}`.
  - `a sleeping session saves the change and wakes with it`. Sleep the session, change `{permissionMode:'acceptEdits', effort:'high'}`, then send a message. The new process's argv has `--permission-mode acceptEdits` and `--effort high`, and no control request was sent before the wake.
  - `resets effort when the cache says the new model lacks it`. With cache `[{value:'haiku', supportedEffortLevels:['low']}]` and session effort `'high'`, a change to `haiku` sends `set_model`, then `apply_flag_settings` with `effortLevel:null`. Meta has no effort, and the event has `effortReset:true`.
  - `keeps effort when the new model's levels are unknown`. Same as above, with an empty cache: no `apply_flag_settings`, and effort stays `'high'`.
  - `a refused mode change saves nothing and names the setting`. With `"set_permission_mode!error"`, `changeSettings(id, {model:'opus', permissionMode:'plan'})` rejects with a `SettingsRefused` whose `setting` is `'permissionMode'`. Meta's model is `'opus'` and its mode is unchanged.
  - `follows Claude's own mode report`. A scenario emitting `system/status permissionMode:'acceptEdits'` updates meta, broadcasts it, and logs `settings.changed {by:'claude'}`. A second identical report logs nothing.
  - `ignores a mode report that arrives before its own change is answered`. The scenario emits `system/status permissionMode:'plan'` before answering `set_permission_mode`. The log has exactly one `settings.changed` (by `you`).
  - `a change made during launch is sent once Claude is ready`. Hold the launch: the fake waits on `noInitReply` plus a later step, or a deferred `claudeCommand`. Change the mode, then let it finish. The transcript has `set_permission_mode` after `initialize`, and a later `system/init` with the old mode doesn't revert meta.
  - `two quick changes apply in order`. Two calls without awaiting the first: the transcript has `set_model opus` before `set_model sonnet`, and meta ends with `'sonnet'`.
  - `a crashed session saves the change for the next start`. The process exits non-zero; `changeSettings` resolves, and the next start's argv carries the new model.
  - `rejects bypassPermissions and an empty model` (plain `Error`).
- [ ] **Step 2: Run them.** Run: `npx vitest run server/sessions/manager.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run them.** Same command. Expected: PASS. Then `npm test` for the server side.
- [ ] **Step 5: Commit:** `feat(sessions): change a session's settings live, and follow Claude's own mode`.

### Task 3: Route

**Files:**
- Modify: `server/http/routes.ts` (beside `POST /api/sessions/:id/interrupt`)
- Test: `server/http/routes.test.ts`

**Interfaces:**
- Consumes: `changeSettings`, `SettingsRefused`.
- Produces: `POST /api/sessions/:id/settings` with body `SessionSettingsChange`. It answers 200 with the `SessionSummary`. It answers 400 for a body with none of the three keys, a mode outside `PERMISSION_MODES`, an empty model, or a non-string non-null effort. It answers 409 with the refusal's message for `SettingsRefused`, and 404 for an unknown session (as other session routes do).

- [ ] **Step 1: Write the failing tests:**
  - `changes settings and answers the session`: 200, and `body.permissionMode === 'acceptEdits'`.
  - `rejects an empty change and bypassPermissions` (400 each).
  - `answers a refusal with 409 and Claude's reason` (`"set_model!error"` reply).
- [ ] **Step 2: Run them.** Run: `npx vitest run server/http/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** using the file's existing `object`, `oneOf` and `HttpError` helpers.
- [ ] **Step 4: Run them.** Same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(http): a route to change a session's settings`.

### Task 4: The conversation line

**Files:**
- Modify: `web/src/timeline.ts` (an item kind `settings`; the `settings.changed` case beside `notice`)
- Modify: `web/src/sessionLabels.ts` (`settingsChangeText`)
- Modify: `web/src/components/Item.tsx` (render the `settings` item)
- Test: `web/src/sessionLabels.test.ts` (create if missing), `web/src/timeline.test.ts`

**Interfaces:**
- Consumes: the `settings.changed` event (Task 1).
- Produces:
  - Timeline item `{ kind: 'settings'; by: 'you' | 'claude'; setting: 'model' | 'effort' | 'permissionMode'; value: string | null; effortReset?: true }`.
  - `settingsChangeText(item: SettingsItem, models: ModelInfo[] | null): string`, with the exact wording in Global Constraints. Model labels come from `modelLabel`, and mode labels from `PERMISSION_MODE_INFO`.

- [ ] **Step 1: Write the failing tests:**
  - `settingsChangeText` gives each wording in Global Constraints: model with and without a reset (cache `[{value:'sonnet', displayName:'Sonnet 5.5'}]` → `Model changed to Sonnet 5.5`), effort `high` and `null`, mode by you (`acceptEdits` → `Permission mode changed to Accept edits`), and by Claude (`Claude switched to Accept edits`).
  - `buildTimeline` turns a `settings.changed` event into a `settings` item, in order between the turns around it.
- [ ] **Step 2: Run them.** Run: `npx vitest run web/src/sessionLabels.test.ts web/src/timeline.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `Item.tsx` renders the line quietly, styled like the existing `info` notice. It reads models from `useSennit((s) => s.settings?.cache.models ?? null)`.
- [ ] **Step 4: Run them.** Same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(conversation): a line for each change to a session's settings`.

### Task 5: Header chips and menus

**Files:**
- Create: `web/src/components/SessionSettings.tsx`, `web/src/components/SessionSettings.module.css`, `web/src/components/SessionSettings.test.tsx`
- Modify: `web/src/components/Conversation.tsx` (replace the model and effort `Chip`s at the header, `:231-232`)

**Interfaces:**
- Consumes: `POST /api/sessions/:id/settings` (Task 3), `modelLabel` / `effortLabel` (`web/src/sessionLabels.ts`), `PERMISSION_MODE_INFO` / `PERMISSION_MODES` (`shared/types.ts`), `post` / `errorMessage` (`web/src/api.ts`).
- Produces: `SessionSettings({ session }: { session: SessionSummary })`, three chip buttons with `aria-haspopup="menu"` and `aria-expanded`. Their accessible names are `Model: <label>`, `Effort: <label>` and `Permission mode: <label>`.

Behaviour:
- **Model menu:** `cache.models`, or the fallback aliases `default`, `opus`, `sonnet`, `haiku` (the same list as `NewSessionForm`; move `FALLBACK_MODELS` into `sessionLabels.ts` and import it in both).
- **Effort menu:** "Model default" plus the session model's `supportedEffortLevels`. No effort chip when the model has no levels, as in New session.
- **Mode menu:** `PERMISSION_MODES` with label, raw name and description, ending with the gates line.
- The current value is marked (`aria-checked` on `menuitemradio`). A click applies it: post `{[setting]: value}`, then close. Effort "Model default" posts `effort: null`.
- While the post is in flight, the chip shows the chosen value dimmed (`data-pending`). On success it shows the server's value, which arrives by broadcast. On error, the menu reopens with the error inline (`role="alert"`) and the chip shows the stored value again.
- Escape and a click outside close the menu. Menus reuse the look of the project menu (`ProjectGroup.tsx`, `styles.projectMenuButton` and its menu).

- [ ] **Step 1: Write the failing tests** (`api.ts` mocked as in `NewSessionForm.test.tsx`):
  - `shows model, effort and permission mode`: the chips' names are `Model: Sonnet 5.5`, `Effort: high effort` and `Permission mode: Ask first`.
  - `choosing a model posts the change`: open the model chip, click `Opus`, and `post` is called with `('/api/sessions/s1/settings', {model:'opus'})`.
  - `Model default posts effort null`.
  - `the mode menu describes each mode and says gates still ask`.
  - `a refused change shows the reason in the menu and keeps the chip`: `post` rejects with `ApiError(409, "Claude refused the permission mode change: …")`, the alert shows it, and the chip still says `Ask first`.
  - `the chip shows the chosen value dimmed until the post settles`.
  - `Escape closes the menu`.
- [ ] **Step 2: Run them.** Run: `npx vitest run web/src/components/SessionSettings.test.tsx web/src/components/Conversation.test.tsx`. Expected: the new tests FAIL. Existing Conversation tests that look for the chip text may need updating to the new names; keep what they check.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** Same command. Expected: PASS.
- [ ] **Step 5: Browser check** (verification rule 6). Build the web into a temp folder. Serve it with a launcher on a scratch home and a spare port, with the fake Claude answering `set_model`, `apply_flag_settings` and `set_permission_mode`. Screenshot dark and light: the header with three chips, each menu open, a pending chip, a refusal in the menu, and the conversation lines after a change.
- [ ] **Step 6: Commit:** `feat(conversation): change model, effort and permission mode from the session header`.

### Task 6: Manual check row and the pull request

**Files:**
- Modify: `docs/manual-checks.md`

- [ ] **Step 1:** Add a row under the protocol checks: "Change settings mid-session (#24). Do: in a running turn, switch the mode to Accept edits, the model to another model, and then to Default, and set effort. / See: each change adds a line; the next tool call or reply uses it (Bash `echo $CLAUDE_EFFORT` shows the effort); a Claude that leaves plan mode on its own shows in the header."
- [ ] **Step 2:** Run `npm run typecheck`, `npm test` and `npm run build`. All pass (verification rules 1-2).
- [ ] **Step 3: Commit:** `docs: a manual check for changing settings mid-session`. Open the pull request per the `issues-and-pull-requests` charter, with `Fixes #7`. It lists the manual-check rows it affects (the new row, and row #13 for the model list), as verification rule 7 asks, and includes the browser-check screenshots.
