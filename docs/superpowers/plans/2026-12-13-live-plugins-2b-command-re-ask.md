# Live Plugins, Plan 2b: Re-asking a Command After Its Files Change — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An approved plugin command asks again, naming the files, when the plugin has changed what that command depends on; a plugin's write to a git hook always asks.

**Architecture:** Pure classifiers in `shared/plugins.ts` decide whether a project path is sensitive, whether a command runs project code, and whether a command names a path. `PluginStore` records each file a plugin writes or deletes per project with a sequence number (migration V5), and the sequence number each command was last allowed at. `PluginAbilities` records changes after a write or delete, asks before a hook write whatever the gate, and asks before an approved command when relevant changes came after its last allow. A plugin ask gains a detail line and a flag for whether Always allow is offered.

**Tech Stack:** Node 24 (`node:sqlite`, `child_process.execFile`), React, vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-13-live-plugins-command-re-ask-design.md` (approved). Builds on plan 2 (`docs/superpowers/plans/2026-12-13-live-plugins-2-writes-and-commands.md`) on the same branch, `feat/live-plugins-2`.

## Global Constraints

- `docs/charters/typescript-code/CHARTER.md`: relative imports with extensions, erasable syntax only, `import type` for types, tests beside their files.
- Never edit a shipped migration; append `SCHEMA_V5` to `MIGRATIONS` in `server/db/migrations.ts`.
- The sensitive-file list, the project-code program list and the hook locations are exactly the design's "Sensitive files", "Commands that run project code" and "Hook writes" sections. General source extensions (`.js`, `.ts`, `.py`, `.rb`, …) are not sensitive.
- Paths are compared as project-relative, `/`-separated, without a leading `./`, case-folded on Windows.
- Order changes by a sequence number from the database, never by clock time.
- Copy, exactly:
  - Re-ask detail: `It changed these since you last allowed it: <a>, <b>`, at most 10 paths, then `, and <N> more`.
  - Hook ask detail: `This file runs when you commit.`
  - The ask's main line keeps plan 2's copy (`run <name> (<argv>)`, `run a new command, <name> (<argv>)`, `write <path>`, `delete <path>`).
- A hook ask offers Allow once and Deny only; the server refuses `always: true` for it.
- Only a plugin's own writes and deletes count as changes. Nothing the person or an agent session changes is recorded.

## Review Focus

1. **Hook folders named by `core.hooksPath`** (relative such as `hooks`, `.githooks`; absolute inside the project; a project that isn't a git repo; git missing from PATH): the configured folder asks on write; a non-repo or a failed git call never breaks or blocks an ordinary write. Test in Task 3.
2. **Sennit restarts between the plugin's write and its run**: the run still re-asks (changes live in the database). Test in Task 2 (a store reopened on the same file) and Task 5.
3. **Spellings of the same path** (`MAKEFILE` on Windows, `./tool.js`, `.\tool.js`, `tool.js`, `sub\tool.js` vs `sub/tool.js`): classified and matched the same way. Test in Task 1.
4. **Two projects**: a change in project A never re-asks a command run on project B, and allowing it on B doesn't mark A's changes seen. Test in Task 2.
5. **Answers that shouldn't stick**: Deny on a re-ask leaves the changes unseen (the next run asks again); a crafted `always: true` on a hook ask gets 400 and the ask stays open. Test in Task 3.

---

### Task 1: Classifying paths and commands

**Files:**
- Modify: `shared/plugins.ts`
- Test: `shared/plugins.test.ts`

**Interfaces:**
- Produces:
  - `normalizePluginPath(p: string, fold: boolean): string`: `\` → `/`, leading `./` removed (repeatedly), trailing `/` removed, lower-cased when `fold`.
  - `isSensitivePath(rel: string, fold: boolean): boolean`: the design's build/config names (matched on the last segment, or the full pattern for `gradle/wrapper/*`, `.cargo/config*`, `Directory.Build.*`), the script extensions, and any file under a `bin/` or `scripts/` segment.
  - `runsProjectCode(argv: string[]): boolean`: the design's list; program = `argv[0]`'s last path segment, lower-cased, with `.exe`/`.cmd`/`.bat` stripped.
  - `namesPath(argv: string[], rel: string, fold: boolean): boolean`: true when any part of `argv`, normalized, equals `rel` normalized.
  - `changedLine(paths: string[]): string`: the re-ask detail copy from Global Constraints.
  - `HOOK_CONFIG_FILES: readonly string[]` = `['.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yml']` and `HOOK_FOLDERS: readonly string[]` = `['.husky', '.githooks']`.

- [ ] **Step 1: Write the failing tests:**
  - `isSensitivePath`: true for `Makefile`, `sub/package.json`, `gradle/wrapper/gradle-wrapper.properties`, `.cargo/config.toml`, `tools/run.sh`, `bin/deploy`, `scripts/x.js`, `app.csproj`; false for `src/app.ts`, `README.md`, `data.json`, `tool.js`. `isSensitivePath('MAKEFILE', true)` true, `isSensitivePath('MAKEFILE', false)` false.
  - `runsProjectCode`: true for `['npm','test']`, `['C:\\x\\npx.cmd','vitest']`, `['cargo','test']`, `['go','generate']`, `['python3','-m','pytest']`, `['node','--test']`, `['make']`; false for `['git','diff','main']`, `['cargo','fmt']`, `['node','tool.js']`, `['python','tool.py']`.
  - `namesPath(['node','./tool.js'], 'tool.js', false)` true; `namesPath(['node','.\\sub\\tool.js'], 'sub/tool.js', false)` true; `namesPath(['node','tool.js'], 'other.js', false)` false; `namesPath(['./gradlew','build'], 'gradlew', false)` true.
  - `changedLine(['a','b'])` → `It changed these since you last allowed it: a, b`; 12 paths → the first 10 then `, and 2 more`.
- [ ] **Step 2: Run** `cd D:/projects/sennit/.claude/worktrees/live-plugins-2 && npx vitest run shared/plugins.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `shared/plugins.ts`, with the lists as exported constants beside the functions so they're easy to extend.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): tell scripts, build files and project-code commands apart`.

### Task 2: Recording changes and allows

**Files:**
- Modify: `server/db/migrations.ts` (append `SCHEMA_V5`), `server/db/migrations.test.ts`
- Modify: `server/plugins/store.ts`, `server/plugins/store.test.ts`

**Interfaces:**
- Consumes: Task 1 (nothing at runtime; the caller passes `sensitive`).
- Produces on `PluginStore`:
  - `recordChange(id: string, projectId: string, rel: string, sensitive: boolean): void`: sets the row's `seq` to one more than the largest `seq` in `plugin_changes` (in a transaction).
  - `changesAfter(id: string, projectId: string, seq: number): { path: string; sensitive: boolean }[]` (by `seq`, oldest first).
  - `latestChangeSeq(): number` (0 when none).
  - `commandAllowedAt(id: string, projectId: string, argv: string[]): number` (0 when never).
  - `markCommandAllowed(id: string, projectId: string, argv: string[], seq: number): void`.

```sql
CREATE TABLE plugin_changes (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  path TEXT NOT NULL, sensitive INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (plugin_id, project_id, path)) STRICT;
CREATE TABLE plugin_command_allows (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  argv TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (plugin_id, project_id, argv)) STRICT;
```

- [ ] **Step 1: Write the failing tests.** `migrations.test.ts`: v4 → v5 with both tables and a `.bak-v4` backup. `store.test.ts`: two `recordChange` calls give increasing `seq`; writing the same path again moves it after a later one (`changesAfter` order); `changesAfter(id, A, s)` returns only project A's and only those after `s` (Review Focus 4); `commandAllowedAt` is 0, then the marked value; marking on B leaves A at 0; a store reopened on the same database file still returns the changes (Review Focus 2); `remove` cascades to both tables.
- [ ] **Step 2: Run** `npx vitest run server/plugins/store.test.ts server/db/migrations.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): remember what a plugin changed and when each command was last allowed`.

### Task 3: The re-ask and the hook ask on the server

**Files:**
- Modify: `shared/plugins.ts` (`PluginAsk` gains `detail: string | null; allowAlways: boolean`)
- Modify: `server/plugins/asks.ts` (the join key includes `detail`; `answer` throws `AlwaysNotOffered` when `always` is true and the ask's `allowAlways` is false)
- Modify: `server/plugins/abilities.ts`, `server/http/routes.ts` (`AlwaysNotOffered` → 400 `This ask can't be always allowed.`), `server/plugins/guide.ts`
- Create: `server/plugins/hooks.ts`
- Test: `server/plugins/abilities.test.ts`, `server/plugins/asks.test.ts`, `server/plugins/hooks.test.ts`, `server/http/routes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; plan 2's `PluginAbilities` (`run`, `runCommand`, `execute`, `changeable`).
- Produces:
  - `hooksFolder(projectRoot: string, run?: (args: string[], cwd: string) => Promise<string>): Promise<string | null>`: runs `git rev-parse --git-path hooks` in the project (the injected `run` defaults to `execFile('git', …)` with a 5 s timeout, `windowsHide`), resolves the answer against the project's real path, and returns it project-relative and normalized when it lies inside the project and outside `.git`, else `null`. Any failure (not a repo, git missing) → `null`.
  - `isHookPath(rel: string, hooksRel: string | null, fold: boolean): boolean`: under `.husky/` or `.githooks/`, under `hooksRel`, or a `HOOK_CONFIG_FILES` name at any depth.
  - In `PluginAbilities.run`, for `files.write`/`files.remove`, after the declaration check and before the gate: `block` refuses as today; otherwise a hook path asks (whatever the gate) with `detail: 'This file runs when you commit.'` and `allowAlways: false`, and skips the normal gate ask. Every other ask passes `allowAlways: true` and `detail: null` unless stated.
  - After a write or delete succeeds: `store.recordChange(pluginId, projectId, rel, isSensitivePath(rel, fold))`.
  - In `runCommand`, after the block and approval checks: `relevant` = `changesAfter(pluginId, projectId, commandAllowedAt(...))` filtered to all of them when `runsProjectCode(argv)`, else those with `sensitive` or `namesPath(argv, path, fold)`. Ask when not approved, the gate is ask, or `relevant` is non-empty; the ask's `detail` is `changedLine(relevant paths)` when `relevant` is non-empty, else `null`. On any allow: `markCommandAllowed(..., latestChangeSeq())` (read before the ask is opened, so a change made while it waits is not marked seen). Deny marks nothing.
  - `PLUGIN_GUIDE` gains two lines: a command asks again after the plugin changes scripts, build files or files it names (and after any change for test runners and build tools); writing a git hook always asks.

- [ ] **Step 1: Write the failing tests:**
  - `hooks.test.ts` with an injected `run`: `.githooks` answer → `.githooks`; `hooks` → `hooks`; an absolute path inside the project → its relative form; `.git/hooks` → `null`; an absolute path outside the project → `null`; `run` rejecting → `null` (Review Focus 1). One real-git test in a temp repo with `core.hooksPath=.githooks` → `.githooks`.
  - `abilities.test.ts`: at allow, writing `.husky/pre-commit` asks with `detail` `This file runs when you commit.` and `allowAlways: false`; writing `lefthook.yml` asks; at block it's refused without an ask; a write to `src/a.ts` at allow doesn't ask and is recorded with `sensitive: false`; a non-repo project's ordinary write works (Review Focus 1).
  - Re-ask: approve `diff` = `[execPath, '-e', '1']`; write `Makefile` → the next `run diff` asks with `It changed these since you last allowed it: Makefile`; allow once → runs, and the following run doesn't ask; deny → the following run asks again (Review Focus 5). Write `src/a.ts` → `diff` doesn't ask; an approved `['npm','test']`-shaped command (use a manifest entry whose program base name is `npm` but run via an injected `commands` recorder) asks after `src/a.ts`. A command `[execPath, 'tool.js']` asks after `tool.js` changed. A change on project B doesn't re-ask on project A.
  - `asks.test.ts`: two asks differing only in `detail` don't join; `answer(id, { allow: true, always: true })` on an `allowAlways: false` ask throws `AlwaysNotOffered` and the ask stays open.
  - `routes.test.ts`: that answer → 400 `This ask can't be always allowed.` (Review Focus 5).
- [ ] **Step 2: Run** `npx vitest run server/plugins/hooks.test.ts server/plugins/abilities.test.ts server/plugins/asks.test.ts server/http/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `fold` is `process.platform === 'win32'`. `hooksFolder` is called only for `files.write`/`files.remove`, once per call.
- [ ] **Step 4: Run.** Expected: PASS; `npm run typecheck` passes after giving every place that builds a `PluginAsk` the two new fields.
- [ ] **Step 5: Commit** `feat(plugins): ask again before a command whose files changed, and before any hook write`.

### Task 4: The ask card

**Files:**
- Modify: `web/src/components/PluginAskCard.tsx`
- Test: `web/src/components/PluginAskCard.test.tsx`

**Interfaces:**
- Consumes: `PluginAsk.detail`, `PluginAsk.allowAlways` (Task 3).
- The card shows `detail` as a second line under `<name> wants to <what>` when it isn't null (plain text, never HTML), and leaves out the Always allow button when `allowAlways` is false.

- [ ] **Step 1: Write the failing tests:** a card with `detail` shows it; a card with `allowAlways: false` has Allow once and Deny and no Always allow; a plain ask renders as before.
- [ ] **Step 2: Run** `npx vitest run web/src/components/PluginAskCard.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Detail text uses the muted token already used in the card's module.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(plugins): show what changed on a plugin's ask, and no always for hooks`.

### Task 5: End-to-end check

**Files:**
- Modify: `test/plugins.e2e.test.ts`, `test/scenarios/plugin-build.json`

- [ ] **Step 1: Extend the e2e test:** after `hi` is approved, the plugin writes `scripts/hi.txt` (sensitive by folder); the next `run hi` asks with the `It changed these…` detail; allow once runs it; a following run doesn't ask. Shut the Sennit down and start a new one on the same home; write nothing; `run hi` doesn't ask; then write `Makefile`, restart again, and `run hi` asks (Review Focus 2). A write to `.husky/pre-commit` at the files.write gate set to allow asks, and an answer with `always: true` gets 400.
- [ ] **Step 2: Run** `npx vitest run test/plugins.e2e.test.ts`. Expected: PASS.
- [ ] **Step 3: Run** `npm run typecheck`, `npm test`, `npm run build`. Expected: all pass.
- [ ] **Step 4: Browser check** (`docs/charters/verification/CHARTER.md` rule 6; scratch home, spare port, never the live home or port 7373; reuse `%TEMP%\sennit-shot\plugins2\`): screenshot a re-ask card with the changed-files line, and a hook ask card without Always allow.
- [ ] **Step 5: Commit** `test(plugins): cover re-asking and hook asks end to end`.
