# Live Plugins, Plan 2: Writes and Commands — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A plugin can write and delete project files and run the commands its manifest declares, each behind its gate, with every new or changed command asked about before its first run, and every command process ended when no page has the plugin open.

**Architecture:** The manifest gains a `commands` map of name → program and arguments. `PluginAbilities` (`server/plugins/abilities.ts`) carries out `files.write`, `files.remove` and `run`; commands run through a new `PluginCommands` registry that spawns without a shell, in the project folder, under a time limit, in a process tree Sennit can kill (a Windows job object, else a process group). Each page gets an id it sends as the `x-sennit-page` header on its event stream and its requests; a new `OpenPlugins` tracker records which plugin each page has open, the `/call` route accepts a call only from a page that has that plugin open, and when the last page with a plugin closes it or drops its connection, that plugin's commands are stopped.

**Tech Stack:** Node 24 (type stripping, `node:sqlite`, `child_process.spawn`), React + zustand, vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-13-live-plugins-design.md`. Plan 1: `docs/superpowers/plans/2026-12-13-live-plugins-1-build-and-open.md`. Decisions: `docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`, `docs/domain/agent-connection/decisions/2026-12-06-no-process-outlives-its-session.md`.

**The three plans.** This is plan 2. Plan 3 (session link and sizes) adds the `session` ability, `send_to_plugin` (which will use `OpenPlugins.pagesWith` from Task 4), the "update waiting · Open" row, Wide, Full, the chat drawer and Esc. After this plan, only `session` calls answer "not available yet".

## Global Constraints

- `docs/charters/typescript-code/CHARTER.md`: relative imports with extensions, erasable syntax only, `import type` for types, tests beside their files.
- Never edit a shipped migration; append `SCHEMA_V4` to `MIGRATIONS` in `server/db/migrations.ts`.
- Manifest commands, exactly: `"commands": { "<name>": ["<program>", "<arg>", …] }`. Name matches `/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/`; the list has 1 to 100 non-empty strings; at most 50 commands. Optional; absent means `{}`.
- A command is identified by its program and arguments (`JSON.stringify(argv)`), not its name. A renamed command with the same list stays approved; a changed list under the same name is new.
- Commands never use a shell: `spawn(argv[0], argv.slice(1), { shell: false, cwd: <project's path>, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })`.
- Command limits: 60 s time limit, 1 MiB kept per stream (the rest dropped, `truncated: true`), at most 4 running at once per plugin.
- A command's environment is Sennit's, minus `CLAUDECODE`, every `CLAUDE_CODE_*` and every `SENNIT_*` key (upper-cased on Windows to compare).
- Write limits: 512 KiB per file written. Nothing is ever written or deleted inside a `.git` folder (any path segment equal to `.git`, case-insensitive), before or after links are resolved.
- The page id header is `x-sennit-page`, a value matching `/^[A-Za-z0-9-]{8,64}$/`. The token rule from plan 1 stands: never in a URL, never handed to a frame.
- Bridge copy (the ask strip): `write <path>`, `delete <path>`, `run <name> (<argv>)`, and for a command not yet approved `run a new command, <name> (<argv>)`, where `<argv>` is each part joined by spaces and a part with a space or quote shown as `JSON.stringify(part)`.

## Review Focus

1. **Writes that leave the project or reach `.git`** (`../x`, an absolute path, a dangling link inside the project pointing outside, `.git/hooks/pre-commit`, `.GIT/config`, a link `docs` → `.git` then `docs/hooks/x`, the project root itself): refused before anything is written, and the path refusals before the person is asked. Test in Task 5.
2. **A command's identity** (same name, changed arguments; same arguments, new name; Run gate at allow with a new command; Run gate at block with an approved one): the changed one asks even at allow, the renamed one does not, block refuses without asking. Test in Task 5.
3. **A page's connection flickers or overlaps** (a reconnect opens a second stream with the same page id before the first closes; a page switches from plugin A to B while another page still has A): the page's plugin is forgotten only when its last stream closes, A's commands stop only when no page has A, and a reconnected page announces its plugin again. Test in Tasks 4 and 6.
4. **Windows programs that need a shell** (`npm`, which is `npm.cmd`; a program not on the PATH): an error naming the program and, on Windows, saying a `.cmd` or `.bat` cannot run without a shell. Never a shell fallback. Test in Task 3.
5. **A runaway command** (never exits; starts a grandchild and exits; prints far more than 1 MiB): the first is stopped at the time limit with its whole tree, the grandchild is stopped when the plugin closes, the output is cut at 1 MiB with `truncated: true` and Sennit's memory stays bounded. Test in Task 3.

---

### Task 1: Manifest commands and the new calls

**Files:**
- Modify: `shared/plugins.ts`
- Test: `shared/plugins.test.ts`

**Interfaces:**
- Produces:
  - `PluginManifest` gains `commands: Record<string, string[]>`.
  - `PluginCall` gains `{ op: 'files.write'; path: string; content: string | { base64: string } }`, `{ op: 'files.remove'; path: string }`, `{ op: 'run'; command: string }`.
  - `PluginSummary` gains `commands: { name: string; argv: string[]; approved: boolean }[]` (from the current version, by name).
  - `type CommandResult = { exitCode: number | null; stdout: string; stderr: string; truncated: boolean }`
  - `formatArgv(argv: string[]): string` (the copy rule in Global Constraints).
  - `abilityForCall`: `files.write`/`files.remove` → `files.write`, `run` → `commands`. `describeCall`: `write <path>`, `delete <path>`, `run <command>` (Task 5 builds the fuller ask copy, which needs the manifest).

- [ ] **Step 1: Write the failing tests** in `shared/plugins.test.ts`:
  - `parseManifest` with `"commands": { "diff": ["git", "diff", "--no-color", "main"] }` and `"abilities": ["commands"]` → `ok`, `commands.diff` equals that list.
  - No `commands` key → `commands: {}`.
  - One problem each, all reported together: a name `"-x"`, a name of 41 characters, an empty list, a list with `""`, a list with a number, 51 commands, `commands` not an object.
  - `commands` declared but `commands` not in `abilities` → `commands are listed but the commands ability is not declared`.
  - `formatArgv(['git', 'commit', '-m', 'a b'])` → `git commit -m "a b"`.
  - `abilityForCall({ op: 'run', command: 'diff' })` → `commands`; `describeCall({ op: 'files.remove', path: 'a.txt' })` → `delete a.txt`.
- [ ] **Step 2: Run** `cd D:/projects/sennit/.claude/worktrees/live-plugins-2 && npx vitest run shared/plugins.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `commands` to the known keys.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm run typecheck`: places that build a `PluginManifest` or `PluginSummary` (tests, `server/plugins/store.ts`) need `commands`. `PluginStore.manifestOf` must default a stored manifest with no `commands` to `{}` (versions saved by plan 1 have none).
- [ ] **Step 5: Commit** `feat(plugins): declare commands in the manifest`.

### Task 2: Approved commands in the database

**Files:**
- Modify: `server/db/migrations.ts` (append `SCHEMA_V4`), `server/db/migrations.test.ts`
- Modify: `server/plugins/store.ts`, `server/plugins/store.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces on `PluginStore`:
  - `isCommandApproved(id: string, argv: string[]): boolean`
  - `approveCommand(id: string, argv: string[]): void` (idempotent)
  - `PluginSummary.commands` filled from the current version's manifest with `approved` from the table.

```sql
CREATE TABLE plugin_commands (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, argv TEXT NOT NULL,
  approved_at TEXT NOT NULL, PRIMARY KEY (plugin_id, argv)) STRICT;
```

- [ ] **Step 1: Write the failing tests.** `migrations.test.ts`: a v3 database migrates to v4 with `plugin_commands` and a `.bak-v3` backup. `store.test.ts`: not approved before, approved after `approveCommand`; approving twice is fine; `['git','diff']` approved does not approve `['git','diff','main']`; `get(id).commands` lists the current version's commands by name with `approved`; `remove` cascades to `plugin_commands`.
- [ ] **Step 2: Run** `npx vitest run server/plugins/store.test.ts server/db/migrations.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): remember which commands the person approved`.

### Task 3: Running a command

**Files:**
- Create: `server/plugins/commands.ts`
- Test: `server/plugins/commands.test.ts`, fixtures under `server/plugins/fixtures/` (small `.mjs` scripts run with `process.execPath`)

**Interfaces:**
- Consumes: `createKillOnCloseJob` (`server/claude/job-object.ts`), `killTree` (`server/claude/kill-tree.ts`), `CommandResult` (Task 1).
- Produces:
  - `commandEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv` (Global Constraints).
  - `class CommandError extends Error` (its message goes to the plugin as the call's error).
  - `class PluginCommands` constructed with `(o: { timeoutMs?: number; outputBytes?: number; perPlugin?: number; createJob?: () => KillOnCloseJob | null; killTree?: typeof killTree } = {})`, defaults 60 000, 1 048 576, 4:
    - `run(pluginId: string, argv: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult>`. It resolves with the exit code and output; it rejects with `CommandError` for `too many commands running (4 at most)`, `program not found: <program>` (on Windows adding `; a .cmd or .bat program cannot run without a shell`), `timed out after 60 s`, and `stopped` (the signal aborted or `stopFor` ran). A stopped or timed-out run settles only after its tree is killed.
    - `stopFor(pluginId: string): Promise<void>`: stops every run of that plugin and waits for them to settle.
    - `stopAll(): Promise<void>`.
    - `running(pluginId: string): number`.
  - Spawn as in Global Constraints, plus `detached: process.platform !== 'win32'` and `env: commandEnv(process.env)`. On Windows put the pid in a kill-on-close job (as `spawnClaude` does, `server/claude/connection.ts`) and close the job to stop; else, and when no job is available, `killTree(pid)`. After a normal exit, close the job too, so a grandchild that outlived the command ends with it.

- [ ] **Step 1: Write the failing tests** (`perPlugin`, `timeoutMs` and `outputBytes` small where it helps; no test waits on wall-clock time except a timeout on a process that never exits):
  - `[process.execPath, fixture('echo.mjs'), 'a b']` → `exitCode: 0`, `stdout` `a b\n`, `truncated: false`. The argument with a space arrives as one argument (proves no shell).
  - A fixture that exits 3 and writes to stderr → `exitCode: 3`, its stderr.
  - The command runs in `cwd` (the fixture prints `process.cwd()`; compare with `canonicalPath`).
  - `commandEnv({ PATH: 'x', SENNIT_TOKEN: 't', CLAUDE_CODE_X: 'y', CLAUDECODE: '1' })` → `{ PATH: 'x' }`.
  - A fixture printing 3 × `outputBytes` → `stdout.length === outputBytes`, `truncated: true`.
  - `['sennit-no-such-program-xyz']` → `program not found: sennit-no-such-program-xyz` (on Windows also the `.cmd` hint). On Windows only: `['npm', '--version']` rejects with the same hint (Review Focus 4).
  - A fixture that never exits, `timeoutMs: 300` → `timed out after 1 s` (seconds shown as `Math.max(1, Math.round(ms / 1000))`), and its process is gone.
  - A fixture that starts a grandchild (it writes the grandchild's pid to a file, then waits on stdin it never gets) → `stopFor` resolves after the run rejects with `stopped`, and `process.kill(grandchildPid, 0)` then throws (Review Focus 5).
  - An aborted `signal` stops the run → `stopped`.
  - With `perPlugin: 1`, a second run of the same plugin while the first waits → `too many commands running (1 at most)`; another plugin's run is unaffected.
- [ ] **Step 2: Run** `npx vitest run server/plugins/commands.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Map a spawn `error` with code `ENOENT` (and `EINVAL` on Windows, which Node gives for a `.cmd` with `shell: false`) to the not-found error.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): run a declared command without a shell, under a time limit`.

### Task 4: Which plugin each page has open

**Files:**
- Create: `server/plugins/pages.ts`
- Modify: `server/http/sse.ts` (page ids), `server/http/routes.ts` (`App` gains `openPlugins: OpenPlugins`; `GET /api/events` passes the page id; new route; `/call` checks the page)
- Test: `server/plugins/pages.test.ts`, `server/http/sse.test.ts`, `server/http/routes.test.ts`

**Interfaces:**
- Produces:
  - `type OpenPlugin = { pluginId: string; projectId: string; besideSessionId: string | null }`
  - `class OpenPlugins` constructed with `(o: { onLastClosed(pluginId: string): void })`:
    - `set(pageId: string, open: OpenPlugin | null): void`: when the page's previous plugin is now open in no page, `onLastClosed(previous)`.
    - `dropPage(pageId: string): void` (same rule).
    - `openIn(pageId: string): OpenPlugin | undefined`
    - `pagesWith(pluginId: string, besideSessionId?: string): string[]` (for plan 3).
  - `SseHub`: constructor gains `onPageGone?: (pageId: string) => void` as a third argument; `attach(res, pageId?: string)`; `hasPage(pageId: string): boolean`. It counts streams per page id and calls `onPageGone` only when a page's last stream closes.
  - `pageIdOf(req: http.IncomingMessage): string | undefined` in `routes.ts`: the `x-sennit-page` header when it matches the pattern, else undefined.
  - Route `POST /api/page/plugin { open: OpenPlugin | null }`: 400 without a valid page id; 409 `This page has no live connection.` when `!hub.hasPage(pageId)`; checks the plugin and project exist (404); then `openPlugins.set`.
  - `/api/plugins/:id/call`: when `openIn(pageIdOf(req))` is missing or its `pluginId`/`projectId` differ from the call's, it answers `{ ok: false, error: 'the plugin is not open in this page' }` without calling `PluginAbilities`.

- [ ] **Step 1: Write the failing tests:**
  - `pages.test.ts`: two pages with A, one switches to B → no `onLastClosed`; the other closes → `onLastClosed('A')` once; `dropPage` of a page with B → `onLastClosed('B')`; `set` with the same plugin again → nothing; `pagesWith('A', 's1')` filters by session.
  - `sse.test.ts`: two streams with page `p1`, the first closes → `onPageGone` not called and `hasPage('p1')` true; the second closes → called once with `p1` (Review Focus 3). A stream with no page id never calls it.
  - `routes.test.ts`: `/api/page/plugin` without the header → 400; with a page id that has no stream → 409; after attaching a stream with that id → 200 and `openIn` set. `/call` from a page with nothing open, with another plugin open, or with another project → `the plugin is not open in this page`. Update plan 1's `/call` tests to open the plugin in their page first.
- [ ] **Step 2: Run** `npx vitest run server/plugins/pages.test.ts server/http/sse.test.ts server/http/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Wire `onPageGone` → `openPlugins.dropPage` in `server/app.ts`, which builds `OpenPlugins` (its `onLastClosed` is wired to commands in Task 5).
- [ ] **Step 4: Run.** Expected: PASS; `npm run typecheck` passes.
- [ ] **Step 5: Commit** `feat(plugins): track which plugin each page has open`.

### Task 5: Writes and commands behind their gates

**Files:**
- Modify: `server/plugins/abilities.ts`, `server/plugins/guide.ts`, `server/http/routes.ts` (`pluginCall` accepts the new ops), `server/app.ts`
- Test: `server/plugins/abilities.test.ts`, `server/http/routes.test.ts`, `server/app.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- `PluginAbilities` deps gain `commands: PluginCommands`.
- `KNOWN_OPS` gains `files.write`, `files.remove`, `run`; only `session` calls still answer `not available yet`.
- `files.write` / `files.remove`, in this order: the lexical outside check (as reads) and the `.git` check on the requested path, both before the gate, so the person is never asked about them (`outside the project`, `Sennit never lets a plugin change anything inside .git`); then the gate with `what` from `describeCall`; then the real path (`inside`), the `.git` check again on the real path, and an `lstat` of the final part: a link there (dangling or not) is refused with `<path> is a link; plugins cannot write through links`. Write: content over 512 KiB → `file too large (512 KB at most)`, checked before the gate; parent folders are created; returns `null`. Remove: files only (`<path> is a folder`), missing → `not found: <path>`; returns `null`.
- `run`, in this order: `commands` declared (`commands is not declared`); the name is in the manifest's `commands` (`no command named "<name>"`); gate `block` → `blocked by your setting for commands`, even for an approved command; when the command is not approved, or the gate is `ask`, ask with the copy from Global Constraints. Allow once runs it without approving it. Always allow approves this exact command and sets the `commands` gate to allow by `person`. Then `commands.run(pluginId, argv, projectRoot, req.signal)`; a `CommandError` becomes the call's error.
- `server/app.ts`: `OpenPlugins.onLastClosed` → `commands.stopFor(pluginId)`; shutdown awaits `commands.stopAll()` before the store closes.
- `PLUGIN_GUIDE`: the manifest's `commands` format with an example; `sennit.files.write(path, content)` (text, `Uint8Array` or `ArrayBuffer`, 512 KB at most), `sennit.files.remove(path)`, `sennit.run(name)` resolving to `{ exitCode, stdout, stderr, truncated }`; no shell (no pipes, globbing or `&&`), runs in the project folder, 60 s limit, 1 MB of output, on Windows name an `.exe` (a `.cmd` such as `npm` cannot run, so use `node` with the script's path); nothing inside `.git` can be changed; every new or changed command is asked about before it first runs.

- [ ] **Step 1: Write the failing tests** in `abilities.test.ts` (a temp project; `commands` faked with a recorder, except one real run):
  - Each row of Review Focus 1 → its refusal, no file created, no ask opened for the lexical ones (`asks.list()` empty).
  - At allow, `write` of `a/b.txt` creates the folder and the text; a `{ base64 }` write round-trips bytes; 512 KiB + 1 → `file too large (512 KB at most)`; `remove` of a folder → `is a folder`; `remove` deletes a file.
  - At the default (ask), a write asks `write a/b.txt` and waits; deny → `denied`, nothing written.
  - Review Focus 2: gate at allow, command not approved → asks `run a new command, diff (git diff --no-color main)`; always → approved and gate allow, the next run does not ask; a version changing `diff`'s arguments → asks again; a version renaming it to `changes` with the same list → no ask; gate at block with an approved command → blocked, no ask; allow once → runs, still not approved.
  - `run` of a name not in the manifest → `no command named "x"`; undeclared → `commands is not declared`.
  - One real run through `PluginCommands` of `[process.execPath, '-e', 'console.log(1)']` returns `exitCode: 0`, `stdout` `1\n`.
  - `session.send`-style op → `not available yet`.
  - `routes.test.ts`: `pluginCall` accepts the three ops and refuses a write with neither text nor `{ base64 }` content (400).
  - `app.test.ts`: closing the only page that has a plugin open calls `stopFor` for it (spy on the commands instance the app builds, or run a never-exiting command and see the call reply `stopped`).
- [ ] **Step 2: Run** `npx vitest run server/plugins/abilities.test.ts server/http/routes.test.ts server/app.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): write project files and run declared commands behind their gates`.

### Task 6: The page announces its plugin and the bridge gains the new calls

**Files:**
- Modify: `web/src/api.ts` (`PAGE_ID`, sent as `x-sennit-page` by `request` and `connectEvents`)
- Create: `web/src/plugins/announce.ts`
- Modify: `web/src/main.tsx`, `web/src/plugins/bridgeScript.ts`, `web/src/plugins/relay.ts`
- Test: `web/src/api.test.ts`, `web/src/plugins/announce.test.ts`, `web/src/plugins/relay.test.ts`, `web/src/plugins/frameDoc.test.ts`

**Interfaces:**
- `export const PAGE_ID: string` = `crypto.randomUUID()` once per page load.
- `startAnnouncing(o: { post: typeof post; current(): State['openPlugin']; subscribe(listener: () => void): () => void }): { connected(): void; stop(): void }`: posts `/api/page/plugin { open }` whenever `openPlugin` changes (compared by value) and on every `connected()`; a 409 is ignored (the next `connected()` sends it again). `main.tsx` calls `connected()` when `connectEvents` reports `open`.
- Bridge: `sennit.files.write(path, content)`, where content is a string, else a `Uint8Array` or `ArrayBuffer` sent as `{ base64 }` (encoded in chunks of 32 KiB with `btoa`); `sennit.files.remove(path)`; `sennit.run(name)`.
- Relay `toCall`: `files.write` needs a text path and content that is text or `{ base64: text }`; `files.remove` a text path; `run` a text command.

- [ ] **Step 1: Write the failing tests:** `request` and `connectEvents` both send `x-sennit-page` equal to `PAGE_ID` (stub `fetch`); `startAnnouncing` posts on a change, not on an unrelated state change, and again on `connected()` with the same value (Review Focus 3's reconnect); a 409 does not throw; the relay forwards each new op and answers `unknown call` for a write with a numeric content; the bridge source defines `files.write`, `files.remove` and `run` (a `frameDoc` test evaluating the built doc's bridge in a jsdom window, posting a `Uint8Array` write and checking the posted `{ base64 }`).
- [ ] **Step 2: Run** `cd D:/projects/sennit/.claude/worktrees/live-plugins-2 && npx vitest run web/src/api.test.ts web/src/plugins`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): tell the server which plugin a page has open, and bridge writes and commands`.

### Task 7: Commands in the Abilities menu

**Files:**
- Modify: `web/src/components/PluginView.tsx`, `web/src/components/PluginView.module.css`
- Test: `web/src/components/PluginView.test.tsx`

**Interfaces:**
- Under the `commands` row of the Abilities menu, one line per `PluginSummary.commands` entry: the name, `formatArgv(argv)` in the code font, and `approved` or `asks before its first run`. Read-only: approval is given by answering an ask.

- [ ] **Step 1: Write the failing tests:** a summary with two commands, one approved, renders both lines with the right marks; a plugin with no commands shows no command lines.
- [ ] **Step 2: Run** `npx vitest run web/src/components/PluginView.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Tokens from `web/src/styles/tokens.css` only.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): show a plugin's commands and their approval`.

### Task 8: End-to-end check

**Files:**
- Modify: `test/plugins.e2e.test.ts`, the plan 1 fake Claude scenario under `test/fake-claude/` (its manifest gains `files.write`, `commands` and a command running `node -e "console.log('hi')"` with `process.execPath` as the program)

- [ ] **Step 1: Extend the e2e test:** the page opens a stream with a page id and announces the plugin; a `files.write` call asks, and answering allow writes the file into the project; a `run` call asks as a new command, always allow returns `stdout` `hi\n`, and a second run does not ask; a call with a page id that has nothing open → `the plugin is not open in this page`; announcing `null` while a never-exiting command runs makes its call answer `stopped`.
- [ ] **Step 2: Run** `npx vitest run test/plugins.e2e.test.ts`. Expected: PASS.
- [ ] **Step 3: Run** `npm run typecheck`, `npm test`, `npm run build`. Expected: all pass.
- [ ] **Step 4: Browser check** (`docs/charters/verification/CHARTER.md` rule 6; scratch home, spare port, the fake Claude scenario, never the live home or port): open the plugin beside its session, trigger a write and a new-command ask, screenshot the strip and the Abilities menu's command lines, answer always allow, run again, close the plugin while a long command runs and confirm its process is gone (Task Manager or `ps`).
- [ ] **Step 5: Commit** `test(plugins): cover writes and commands end to end`. No `docs/manual-checks.md` rows are affected: nothing here changes how Claude is launched or talked to.
