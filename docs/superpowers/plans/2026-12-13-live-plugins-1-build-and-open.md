# Live Plugins, Plan 1: Build and Open — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person can ask any plain session's agent to build a live plugin, watch it reload beside the conversation in Split, save versions, and open it again on its own, with read-only and plugin-data abilities gated per plugin.

**Architecture:** Plugins live in the database (new migration). The agent edits a work folder under `<home>/plugins/<id>/work/` with its normal tools and calls new `sennit` MCP tools that plain sessions now get. The web page builds each plugin as a `srcdoc` iframe with `sandbox="allow-scripts"` and a bridge script; the page relays bridge calls to `POST /api/plugins/:id/call`, where the server checks the declaration, then the ability's gate, holding an ask as a plugin ask shown in a strip on the plugin and in Needs you.

**Tech Stack:** Node 24 (type stripping, `node:sqlite`), React + zustand, vitest + Testing Library, the existing `sennit` in-process MCP server.

**Spec:** `docs/superpowers/specs/2026-12-13-live-plugins-design.md`. Decisions: `docs/domain/interface/decisions/2026-12-13-live-plugins-act-themselves.md`, `docs/domain/interface/decisions/2026-12-13-live-plugins-run-in-a-sandboxed-frame.md`, `docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`.

**The three plans.** This is plan 1. Plan 2 (writes and commands): the `files.write` and `commands` abilities, per-command approval, the server tracking which plugin each page has open, and ending command processes. Plan 3 (session link and sizes): the `session` ability, `send_to_plugin`, the "update waiting · Open" row, Wide, Full, the chat drawer and Esc. In plan 1 a manifest may already declare `files.write`, `commands` and `session`; their calls answer "not available yet".

## Global Constraints

- `docs/charters/typescript-code/CHARTER.md`: relative imports with extensions, erasable syntax only, `import type` for types, tests beside their files.
- Never edit a shipped migration; append `SCHEMA_V3` to `MIGRATIONS` in `server/db/migrations.ts`.
- Ability ids, exactly: `files.read`, `files.write`, `data`, `commands`, `session`. Defaults: `files.read` allow, `files.write` ask, `data` allow, `commands` ask, `session` allow.
- Gate actions are the existing `GateAction` (`'allow' | 'ask' | 'block'`).
- An ability first declared before a plugin's first saved version starts at its default; first declared after, it starts at `ask`. A setting, once stored, is never changed by a save, a dropped ability or a rollback; only the person changes it.
- Limits: 20 MB per version in total, 5 MB per file, 500 files.
- The manifest file is `sennit-plugin.json` at the work folder's root; the entry is `index.html` at the root.
- Plugin files and data never go in the person's repo: only under `<home>/plugins/` and in the database.
- The frame: `<iframe sandbox="allow-scripts">`, never `allow-same-origin`, built from `srcdoc`; its document carries a CSP meta tag `default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:`.
- The token is never put in a URL or handed to a frame.
- The agent never opens a plugin; only the person does.
- Plain sessions now launch with the `sennit` MCP server and `--add-dir <home>/plugins`. That is a protocol change: the PR lists the affected rows of `docs/manual-checks.md` (`docs/charters/verification/CHARTER.md` rule 7).
- Copy: the bar's plugin ask reads `<Plugin name> wants to <what>`, e.g. `Diff viewer wants to read src/app.ts`.

## Review Focus

1. **Paths that escape the project** (`../x`, an absolute path, a Windows drive or UNC path, a link inside the project pointing outside): refused with "outside the project", never read. Test in Task 6.
2. **A save that adds an ability after the first version**: it starts at ask even when its default is allow, and the person's earlier settings survive the save. Test in Task 3.
3. **A message from a frame that isn't the open plugin's** (a stale frame after switching plugins, or another window): ignored, never relayed. Test in Task 10.
4. **A broken work folder** (no `index.html`, `sennit-plugin.json` missing or not JSON, a file over 5 MB, more than 500 files): `save_plugin` returns every problem and keeps the current version. Test in Task 4.
5. **Two sessions on one plugin, or a save after a rollback**: the second session is refused with which session holds it; the stale save is refused. Test in Task 7.

---

### Task 1: Shared plugin types and the manifest

**Files:**
- Create: `shared/plugins.ts`
- Test: `shared/plugins.test.ts`

**Interfaces:**
- Produces:
  - `type Ability = 'files.read' | 'files.write' | 'data' | 'commands' | 'session'`, `const ABILITIES: readonly Ability[]`, `const ABILITY_DEFAULTS: Record<Ability, GateAction>`
  - `type PluginManifest = { name: string; description: string; abilities: Ability[] }`
  - `parseManifest(raw: string): { ok: true; manifest: PluginManifest } | { ok: false; problems: string[] }`
  - `const PLUGIN_LIMITS = { versionBytes: 20 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, files: 500 }`
  - `type PluginSummary = { id: string; name: string; description: string; currentVersion: number | null; abilities: Ability[]; gates: Partial<Record<Ability, GateAction>>; abilitiesChanged: boolean; work: { holderSessionId: string; baseVersion: number | null } | null; updatedAt: string }`
  - `type PluginVersionInfo = { number: number; note: string; savedAt: string; abilities: Ability[] }`
  - `type PluginFile = { path: string; base64: string }`
  - `type PluginCall = { op: 'files.read'; path: string } | { op: 'files.list'; path: string } | { op: 'data.get'; key: string } | { op: 'data.set'; key: string; value: unknown }`
  - `type PluginAsk = { id: string; pluginId: string; pluginName: string; ability: Ability; what: string; createdAt: string }`
  - `abilityForCall(call: PluginCall): Ability` and `describeCall(call: PluginCall): string` (`files.read` → `read <path>`, `files.list` → `list <path>`)

- [ ] **Step 1: Write the failing tests** in `shared/plugins.test.ts`:
  - `parseManifest('{"name":"Diff viewer","description":"Shows diffs","abilities":["files.read","data"]}')` → `ok: true` with those values.
  - Not JSON → `ok: false`, problems contain `sennit-plugin.json is not valid JSON`.
  - Missing name, empty name, name over 60 characters, an unknown ability `"network"`, a duplicate ability → one problem each, all reported together.
  - `ABILITY_DEFAULTS` equals `{ 'files.read': 'allow', 'files.write': 'ask', data: 'allow', commands: 'ask', session: 'allow' }`.
  - `describeCall({ op: 'files.read', path: 'src/app.ts' })` → `read src/app.ts`.
- [ ] **Step 2: Run** `cd D:/projects/sennit && npx vitest run shared/plugins.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `shared/plugins.ts` to the interfaces above. Description is optional in JSON and defaults to `''`; extra manifest keys are a problem (`unknown key "x"`), so plan 2's `commands` key is added deliberately then.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): add plugin types and manifest parsing`.

### Task 2: Database tables and the plugin store

**Files:**
- Modify: `server/db/migrations.ts` (append `SCHEMA_V3`)
- Modify: `server/db/migrations.test.ts`
- Create: `server/plugins/store.ts`
- Test: `server/plugins/store.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces: `class PluginStore` constructed with `(db: Db)`:
  - `create(name: string, description: string): PluginSummary` (id: `crypto.randomUUID()`)
  - `list(): PluginSummary[]` (by name), `get(id: string): PluginSummary | undefined`
  - `saveVersion(id: string, manifest: PluginManifest, files: PluginFile[], note: string): number`
  - `versions(id: string): PluginVersionInfo[]` (newest first)
  - `files(id: string, version: number): PluginFile[]`, `manifestOf(id: string, version: number): PluginManifest`
  - `setCurrent(id: string, version: number): void`
  - `gate(id: string, ability: Ability): GateAction | undefined`, `setGate(id: string, ability: Ability, action: GateAction, by: 'default' | 'person'): void`
  - `markAbilitiesChanged(id: string, changed: boolean): void`
  - `work(id: string): { holderSessionId: string; baseVersion: number | null } | undefined`, `setWork(id: string, w: { holderSessionId: string; baseVersion: number | null } | null): void`
  - `dataGet(id: string, projectId: string, key: string): unknown`, `dataSet(id: string, projectId: string, key: string, value: unknown): void`
  - `remove(id: string): void`

`SCHEMA_V3` tables (STRICT, like V1):
```sql
CREATE TABLE plugins (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, current_version INTEGER,
  abilities_changed INTEGER NOT NULL DEFAULT 0, work_holder TEXT, work_base INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE TABLE plugin_versions (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, number INTEGER NOT NULL,
  manifest TEXT NOT NULL, note TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plugin_id, number)) STRICT;
CREATE TABLE plugin_files (plugin_id TEXT NOT NULL, number INTEGER NOT NULL, path TEXT NOT NULL, content BLOB NOT NULL,
  PRIMARY KEY (plugin_id, number, path), FOREIGN KEY (plugin_id, number) REFERENCES plugin_versions (plugin_id, number) ON DELETE CASCADE) STRICT;
CREATE TABLE plugin_gates (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, ability TEXT NOT NULL,
  action TEXT NOT NULL, set_by TEXT NOT NULL, PRIMARY KEY (plugin_id, ability)) STRICT;
CREATE TABLE plugin_data (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (plugin_id, project_id, key)) STRICT;
```

- [ ] **Step 1: Write the failing tests.** In `migrations.test.ts`: a v2 database migrates to v3 with the five tables, and a backup `.bak-v2` is made. In `store.test.ts` (in-memory db via `openDb(':memory:')` + `migrate`): create then `get` returns `currentVersion: null`; two `saveVersion` calls return 1 then 2 and set current to 2; `files(id, 1)` round-trips binary content byte for byte; `setCurrent(id, 1)` then `get` → 1; `versions` newest first; `setGate` then `gate`; `dataSet` then `dataGet` for project A, and `dataGet` for project B is `undefined`; `remove` cascades (no rows left in any table).
- [ ] **Step 2: Run** `npx vitest run server/plugins/store.test.ts server/db/migrations.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `SCHEMA_V3` and `PluginStore`. `saveVersion` runs in `transaction()`. `PluginSummary.abilities` and `.gates` come from the current version's manifest and `plugin_gates`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): store plugins, versions, gates and data in the database`.

### Task 3: Ability gates

**Files:**
- Create: `server/plugins/gates.ts`
- Test: `server/plugins/gates.test.ts`

**Interfaces:**
- Consumes: `PluginStore` (Task 2), `ABILITY_DEFAULTS` (Task 1).
- Produces:
  - `declareAbilities(store: PluginStore, id: string, abilities: Ability[]): Ability[]`: stores a row for each ability with none yet, at `ABILITY_DEFAULTS[a]` when the plugin has no saved version, else at `'ask'` (`set_by 'default'`); returns the abilities newly stored after the first save (used to set `abilitiesChanged`).
  - `abilityAction(store: PluginStore, id: string, declared: Ability[], ability: Ability): GateAction | 'undeclared'`

- [ ] **Step 1: Write the failing tests:**
  - No version yet: declaring `files.read`, `files.write` stores allow and ask (the defaults); returns `[]`.
  - After a saved version: declaring `data` for the first time stores `ask` (default would be allow); returns `['data']`.
  - The person set `files.read` to block; a later declaration of `files.read` leaves it at block.
  - Dropped then declared again: a version without `data`, then one with it → the earlier stored setting, not a new one.
  - `abilityAction` for an ability not in `declared` → `'undeclared'`, even when a row exists.
- [ ] **Step 2: Run** `npx vitest run server/plugins/gates.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the two functions.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): gate each plugin ability with first-save defaults`.

### Task 4: The work folder

**Files:**
- Create: `server/plugins/work.ts`
- Test: `server/plugins/work.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `pluginsDir(home: string): string` → `<home>/plugins`; `workDir(home: string, id: string): string` → `<home>/plugins/<id>/work`
  - `readWork(dir: string): Promise<{ ok: true; manifest: PluginManifest; files: PluginFile[] } | { ok: false; problems: string[] }>`: walks the folder (skips nothing but follows no links: a link is a problem `links are not allowed: <path>`), paths use `/`, checks `index.html` exists, parses `sennit-plugin.json`, enforces `PLUGIN_LIMITS`, reports every problem at once.
  - `fillWork(dir: string, files: PluginFile[]): Promise<void>`: empties the folder, writes the files.
  - `workDiffers(dir: string, files: PluginFile[]): Promise<boolean>`

- [ ] **Step 1: Write the failing tests** (in a temp folder): a valid folder reads with sorted `/` paths and the manifest; missing `index.html` → `index.html is missing`; bad JSON → the Task 1 problem; a 5 MB + 1 byte file → `<path> is over 5 MB`; 501 files → `more than 500 files`; all four together report four problems; `fillWork` then `readWork` round-trips; `workDiffers` false after `fillWork`, true after editing one file. On non-Windows, a symlink in the folder → the links problem (skip on Windows when creating a link is not permitted).
- [ ] **Step 2: Run** `npx vitest run server/plugins/work.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): read and fill a plugin's work folder`.

### Task 5: Plugin asks

**Files:**
- Create: `server/plugins/asks.ts`
- Modify: `shared/types.ts` (`Snapshot` gains `plugins: PluginSummary[]` and `pluginAsks: PluginAsk[]`; `ServerEvent` gains `{ type: 'plugins'; plugins: PluginSummary[] }`, `{ type: 'plugin.ask.opened'; ask: PluginAsk }`, `{ type: 'plugin.ask.closed'; id: string }`, `{ type: 'plugin.work'; pluginId: string; revision: number }`)
- Test: `server/plugins/asks.test.ts`

**Interfaces:**
- Produces: `class PluginAsks` constructed with `(broadcast: (e: ServerEvent) => void)`:
  - `ask(a: Omit<PluginAsk, 'id' | 'createdAt'>): Promise<{ allow: boolean; always: boolean }>`
  - `answer(id: string, a: { allow: boolean; always: boolean }): void` (throws `InboxGone` from `server/sessions/inbox.ts` when unknown)
  - `withdrawFor(pluginId: string): void` (resolves each as deny, closes it)
  - `list(): PluginAsk[]` (oldest first)

- [ ] **Step 1: Write the failing tests:** `ask` broadcasts `plugin.ask.opened` and stays pending; `answer` resolves it and broadcasts `plugin.ask.closed`; a second `answer` throws `InboxGone`; `withdrawFor` resolves deny and closes; `list` order.
- [ ] **Step 2: Run** `npx vitest run server/plugins/asks.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS. Also `npm run typecheck`: the new `Snapshot` fields will fail `server/app.ts` and web tests that build snapshots; add `plugins: []`, `pluginAsks: []` where they are built (the app's are filled in Task 8).
- [ ] **Step 5: Commit** `feat(plugins): hold a plugin's asks for the person`.

### Task 6: The abilities service

**Files:**
- Create: `server/plugins/abilities.ts`
- Test: `server/plugins/abilities.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5; `ProjectStore` (`server/store/projects.ts`) for the project's path; `canonicalPath` from `server/paths.ts`.
- Produces: `class PluginAbilities` constructed with `{ store: PluginStore; asks: PluginAsks; projectPath(projectId: string): string | undefined; workManifest(pluginId: string): Promise<PluginManifest | undefined> }`:
  - `call(req: { pluginId: string; projectId: string; source: 'version' | 'work'; call: PluginCall }): Promise<{ ok: true; result: unknown } | { ok: false; error: string }>`
  - Order: the plugin exists → declared abilities (current version's manifest, or the work folder's for `source: 'work'`; the work path also runs `declareAbilities`) → `abilityAction`: `undeclared` → error `<ability> is not declared`; `block` → `blocked by your setting for <ability>`; `ask` → `asks.ask(...)`, deny → `denied`, `always` → `setGate(..., 'allow', 'person')` → execute.
  - `files.read`: UTF-8 text when valid UTF-8, else `{ base64 }`; `files.list`: `{ name, kind: 'file' | 'folder' }[]`. Both resolve the real path and refuse anything outside the project's real path with `outside the project`. A missing file → `not found: <path>`.
  - `files.write`, `commands`, `session` → `not available yet` (plans 2 and 3).
  - `data.get`/`data.set`: values must survive `JSON.stringify` and be at most 1 MB serialized, else `value too large`.

- [ ] **Step 1: Write the failing tests:** each row of Review Focus 1 (`../x`, `/etc/passwd` or `C:\Windows\win.ini`, `\\server\share\x`, a link inside the project to a file outside, created only where the OS allows) → `outside the project`; a declared `files.read` at allow reads text; a binary file comes back as base64; at ask, the read waits until `asks.answer` and then proceeds; deny → `denied`; always → the gate is stored as allow by `person` and the next read does not ask; undeclared → `files.read is not declared`; `files.write` → `not available yet`; data round-trip per project; a 1 MB + 1 value → `value too large`.
- [ ] **Step 2: Run** `npx vitest run server/plugins/abilities.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): carry out a plugin's reads and data behind its gates`.

### Task 7: Agent tools in plain sessions

**Files:**
- Create: `server/plugins/tools.ts`, `server/plugins/guide.ts`
- Modify: `server/claude/connection.ts` (`ClaudeLaunch.addDirs?: string[]` → one `--add-dir <dir>` per entry, placed before `--allowedTools`)
- Modify: `server/sessions/manager.ts` (`SessionManagerDeps.plainLaunch?(meta: SessionMeta): { tools: ToolHost; addDirs: string[] }`, used when the session has no `workflow`)
- Test: `server/plugins/tools.test.ts`, `server/claude/connection.test.ts`, `server/sessions/manager.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: `pluginTools(deps: { home: string; store: PluginStore; sessionId: string; onChange(): void }): ToolHost` with tools:
  - `create_plugin { name, description }` → creates, makes the work folder, sets the holder to this session, returns the id, the work folder path and `PLUGIN_GUIDE`.
  - `edit_plugin { plugin, discard?: boolean }` → refused when another session holds it (`held by session <id>; ask the person to release it`); fills the work folder from the current version unless it already differs from its base and `discard` is not set (then says so and keeps it); a plugin with no version yet just gets its (empty) work folder created; sets holder and base; returns path and `PLUGIN_GUIDE`.
  - `save_plugin { plugin, note }` → refused unless this session holds it; refused when `work.baseVersion !== currentVersion` (`the plugin was rolled back or changed since you started; call edit_plugin with discard`); `readWork` problems returned as an error listing each; else `declareAbilities`, `saveVersion`, base set to the new number, `abilitiesChanged` set when new abilities came back, `onChange()`. Returns `saved version <n>` plus `new abilities the person will see: …` when any.
  - `list_plugins {}` → name, id, description, declared abilities, current version for each.
- `PLUGIN_GUIDE`: a constant string telling the agent the folder layout, the manifest format with the ability ids, that the frame has no network so libraries must be bundled as files, and the bridge API from Task 10 (`sennit.files.read/list`, `sennit.data.get/set`, `sennit.theme`, `sennit.context`, all returning promises).
- `plugin` accepts the id or the exact name.

- [ ] **Step 1: Write the failing tests:** create → folder exists, holder set; a second session's `edit_plugin` → the held message; `save_plugin` with no `index.html` → error lists it, `currentVersion` still null; a valid save → version 1, base 1; `setCurrent(id, …)` rollback then `save_plugin` → the rolled-back refusal; `edit_plugin` with unsaved edits keeps them, with `discard: true` replaces them; a save that adds `data` after version 1 reports it as new. In `connection.test.ts`: `addDirs: ['/a', '/b']` produces `--add-dir /a --add-dir /b` before `--allowedTools`. In `manager.test.ts`: a plain session's launch gets `plainLaunch`'s tools and dirs; a workflow session's does not.
- [ ] **Step 2: Run** `npx vitest run server/plugins/tools.test.ts server/claude/connection.test.ts server/sessions/manager.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): let a session's agent create, edit and save plugins`.

### Task 8: Routes, wiring and live reload

**Files:**
- Modify: `server/http/routes.ts` (`App` gains `plugins: PluginStore; pluginAbilities: PluginAbilities; pluginAsks: PluginAsks; pluginWork: { watch(id: string): void; unwatch(id: string): void }`)
- Modify: `server/app.ts` (build them, fill the snapshot's `plugins` and `pluginAsks`, pass `plainLaunch`)
- Create: `server/plugins/watch.ts`
- Test: `server/http/routes.test.ts`, `server/plugins/watch.test.ts`

**Interfaces:**
- Produces routes (all behind the existing token check):
  - `POST /api/plugins { name, description }` → `PluginSummary` (for "+ New plugin"; the person, not the agent, creates it; holder empty until a session's `edit_plugin`).
  - `GET /api/plugins/:id/files?source=version|work&version=<n>` → `{ manifest: PluginManifest; files: PluginFile[]; version: number | null }`; `work` reads the folder and returns problems as 409 with `{ problems }`.
  - `GET /api/plugins/:id/versions` → `PluginVersionInfo[]`.
  - `POST /api/plugins/:id/call { projectId, source, call }` → the `PluginAbilities.call` result.
  - `POST /api/plugins/:id/gates { ability, action }` → stored by `person`, then `plugins` broadcast.
  - `POST /api/plugins/:id/rollback { version }`, `POST /api/plugins/:id/seen` (clears `abilitiesChanged`), `POST /api/plugins/:id/release` (clears the holder).
  - `POST /api/plugin-asks/:id/answer { allow, always }` → 409 on `InboxGone`.
  - `POST /api/plugins/:id/watch` and `/unwatch` → start or stop watching the work folder.
- `watch.ts`: `watchWork(dir: string, onChange: () => void, debounceMs = 200): () => void` using `fs.watch(dir, { recursive: true })`; each change broadcasts `{ type: 'plugin.work', pluginId, revision }` with a counter.
- Every store change (save, rollback, gate, seen, release, create) broadcasts `{ type: 'plugins', plugins: store.list() }`.
- Deleting a session clears it as holder of any plugin's work folder (hook where `session.removed` is broadcast).

- [ ] **Step 1: Write the failing tests:** each route's happy path and its 404 for an unknown plugin; `call` with `source: 'work'` on a folder with problems → the error; an unauthenticated request → 401 (as existing routes); `watchWork` with an injected debounce fires once for three quick writes (drive the timer with vitest fake timers, not a wait).
- [ ] **Step 2: Run** `npx vitest run server/http/routes.test.ts server/plugins/watch.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS; `npm run typecheck` passes.
- [ ] **Step 5: Commit** `feat(plugins): serve plugins over the API and reload on work changes`.

### Task 9: Web state and the Plugins list

**Files:**
- Modify: `web/src/store.ts` (`State.plugins: Record<string, PluginSummary>`, `pluginAsks: PluginAsk[]`, `workRevision: Record<string, number>`, `openPlugin: { pluginId: string; projectId: string; besideSessionId: string | null } | null`; handle the four new events)
- Create: `web/src/pluginActions.ts` (`openPluginOnItsOwn(pluginId: string): void`, `openPluginBeside(pluginId: string, sessionId: string): void`, `closePlugin(): void`, `newPlugin(name: string, projectId: string): Promise<void>`, `editWithAgent(pluginId: string): Promise<void>`)
- Create: `web/src/components/PluginList.tsx`
- Modify: `web/src/components/StreamList.tsx`, `web/src/attention.ts` (`attentionCount` adds `pluginAsks.length`)
- Test: `web/src/store.test.ts`, `web/src/pluginActions.test.ts`, `web/src/components/PluginList.test.tsx`, `web/src/attention.test.ts`

**Interfaces:**
- `openPluginOnItsOwn` uses the selected session's project, else the first project; it clears the selected session and feature (the middle shows the plugin). `openPluginBeside` keeps the session selected. Selecting a session or feature closes a plugin opened on its own; it leaves one opened beside that same session.
- `newPlugin`: `POST /api/plugins`, then `POST /api/sessions` in that project with the project's defaults and the prompt `Build a live plugin called "<name>" (id <id>). Call edit_plugin with that id first, then ask me what it should do.`, then `openPluginBeside`.
- `editWithAgent`: a new session with the prompt `Change the live plugin "<name>" (id <id>). Call edit_plugin first, then ask me what to change.`, then `openPluginBeside`.
- `PluginList`: a "Plugins" heading after the projects, a row per plugin (name; a mark when `abilitiesChanged`), and "+ New plugin" opening a name field.

- [ ] **Step 1: Write the failing tests:** store reducers for the four events (and `snapshot` fills `plugins` and `pluginAsks`; a snapshot without the open plugin closes it); selecting another session closes an on-its-own plugin but not one beside that session; `newPlugin` posts in order and opens beside the new session; `PluginList` renders rows and the changed mark; `attentionCount` counts plugin asks.
- [ ] **Step 2: Run** `npx vitest run web/src/store.test.ts web/src/pluginActions.test.ts web/src/components/PluginList.test.tsx web/src/attention.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): list plugins and track the open one in the page`.

### Task 10: The frame and the bridge

**Files:**
- Create: `web/src/plugins/frameDoc.ts`, `web/src/plugins/bridgeScript.ts`, `web/src/plugins/relay.ts`
- Create: `web/src/components/PluginFrame.tsx`
- Test: `web/src/plugins/frameDoc.test.ts`, `web/src/plugins/relay.test.ts`, `web/src/components/PluginFrame.test.tsx`

**Interfaces:**
- `buildFrameDoc(files: PluginFile[], theme: Record<string, string>, context: { pluginName: string; projectName: string; session: boolean }, nonce: string): { srcdoc: string; revoke(): void }`: makes blob URLs for every file but `index.html`, rewrites `src`/`href` attributes in `index.html` that name a plugin file to its blob URL (relative to the root, `./` allowed), injects the CSP meta tag from Global Constraints and `BRIDGE_SCRIPT` as the first script. CSS `url()` inside plugin stylesheets is the plugin's job (the guide says to inline or use the bridge); not rewritten.
- `BRIDGE_SCRIPT` (a string): defines `window.sennit` with `files.read(path)`, `files.list(path)`, `data.get(key)`, `data.set(key, value)`, `theme`, `context`, `onTheme(cb)`; each call posts `{ sennit: nonce, id, call }` to `parent` with target `'*'` and resolves on the reply with the same `id`.
- `startRelay(opts: { frame: () => Window | null; nonce: string; pluginId: string; projectId: string; source: 'version' | 'work'; post: typeof post }): () => void`: listens for `message`; ignores any event whose `source` isn't `frame()` or whose `sennit` isn't `nonce`; validates `call` against `PluginCall`; posts to `/api/plugins/:id/call`; replies `{ sennit: nonce, id, result | error }` to the frame. Returns the stop function.
- `PluginFrame({ pluginId, projectId, source, revision })`: fetches files, builds the doc with a fresh `crypto.randomUUID()` nonce, renders `<iframe sandbox="allow-scripts" srcdoc=…>`, starts the relay, revokes and stops on change or unmount; re-sends the theme on a theme change (a `postMessage` the bridge turns into `onTheme`).

- [ ] **Step 1: Write the failing tests:** `buildFrameDoc` output contains the CSP meta, the bridge before any plugin script, `blob:` in place of `./app.js`, and never the string `allow-same-origin` or the token; relay ignores a message from another window, one with a wrong nonce, and an unknown `op`; relay posts a valid call and replies with the result; after the relay is stopped, a message is ignored (the stale-frame case, Review Focus 3); `PluginFrame` renders the iframe with `sandbox="allow-scripts"` exactly.
- [ ] **Step 2: Run** `npx vitest run web/src/plugins web/src/components/PluginFrame.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): run a plugin in a sandboxed frame with a bridge`.

### Task 11: The plugin view, the ask strip and Split

**Files:**
- Create: `web/src/components/PluginView.tsx`, `web/src/components/PluginView.module.css`, `web/src/components/PluginAskCard.tsx`
- Modify: `web/src/components/App.tsx`, `web/src/components/App.module.css`, `web/src/components/Inbox.tsx`
- Test: `web/src/components/PluginView.test.tsx`, `web/src/components/PluginAskCard.test.tsx`, `web/src/components/App.test.tsx`

**Interfaces:**
- `PluginView`: Sennit's bar (name; project, as a picker when on its own; Abilities menu listing each declared ability with allow/ask/block, posting to `/gates` and `/seen`; version menu from `/versions` with Roll back; Edit with agent; Reload, which rebuilds the frame; Release, shown when another session holds the work folder, posting `/release`; close), then the ask strip (this plugin's asks as `PluginAskCard`s), then `PluginFrame` with `source: 'work'` and `revision: workRevision[id]` when `besideSessionId` is the session holding the work folder, else `source: 'version'`. A plugin with no version and no work folder shows "Nothing saved yet". On mount beside the holder it posts `/watch`, and `/unwatch` on unmount.
- `PluginAskCard({ ask })`: `<name> wants to <what>`, buttons Allow once, Always allow, Deny, posting to `/api/plugin-asks/:id/answer`. The same component goes in the strip and in `Inbox` (in Needs you, a click on the card's title opens the plugin on its own).
- `App`: when `openPlugin` is set with no `besideSessionId`, the middle is `PluginView`. With `besideSessionId`, the middle is the conversation (with composer) on the left and `PluginView` on the right at a 32% / 68% split of the middle, and Needs you is hidden behind `NeedsYouTab` (as the subagent panel's middle-width mode does).

- [ ] **Step 1: Write the failing tests:** on its own, the middle has `PluginView` and Needs you shows; beside a session, the conversation and `PluginView` both render and `NeedsYouTab` shows with the count including plugin asks; a plugin ask appears both in the strip and in Needs you, and answering one removes both (via `plugin.ask.closed`); the Abilities menu posts the chosen action; Roll back posts the version.
- [ ] **Step 2: Run** `npx vitest run web/src/components/PluginView.test.tsx web/src/components/PluginAskCard.test.tsx web/src/components/App.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Styles use tokens from `web/src/styles/tokens.css` only; the bar is a Sennit surface (`--surface`, `--line`), the ask strip uses the Needs you colour (`--need`) for its edge only.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): show a plugin on its own or beside its session`.

### Task 12: End-to-end check

**Files:**
- Test: `test/plugins.e2e.test.ts`, plus a scenario under `test/fake-claude/` that calls `create_plugin`, writes `index.html` and `sennit-plugin.json` into the returned folder, and calls `save_plugin`.

- [ ] **Step 1: Write the e2e test** (pattern: `test/helpers.ts`): a plain session runs the scenario; afterwards `GET /api/plugins/:id/files?source=version` returns version 1 with the files; a `files.read` call for a project file at its default (allow) returns its text; one for `../outside.txt` returns `outside the project`.
- [ ] **Step 2: Run** `npx vitest run test/plugins.e2e.test.ts`. Expected: PASS once Tasks 1–11 are in.
- [ ] **Step 3: Run** `npm run typecheck`, `npm test`, `npm run build`. Expected: all pass.
- [ ] **Step 4: Browser check** (`docs/charters/verification/CHARTER.md` rule 6): build into a temp folder, launch with a scratch home and the fake Claude scenario, open the plugin on its own and beside its session, trigger an ask (set `files.read` to ask), and screenshot each. Confirm the frame cannot read `localStorage` of the page (the plugin's `localStorage` access throws in an opaque origin).
- [ ] **Step 5: Commit** `test(plugins): cover building and opening a plugin end to end`. The PR lists the `docs/manual-checks.md` rows affected by plain sessions gaining `--add-dir` and the `sennit` MCP server.
