# Sennit Part 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web app (`sennit`) that runs any number of headless Claude Code sessions across all your repos, with a chat view, a "Needs you" inbox, and personal tool gates that fail closed.

**Architecture:** One Node server spawns `claude -p` processes and speaks the stream-json control protocol to them; everything Claude-specific is translated into protocol-neutral events in `server/claude/`. A session manager owns lifecycles and append-only event logs in `~/.sennit/`. A React app gets one SSE stream with a snapshot and then events, and sends actions as JSON POSTs.

**Tech Stack:** Node ≥ 22.18, TypeScript (erasable syntax only, `.ts` import extensions, compiled by `tsc` with `rewriteRelativeImportExtensions`), `node:http` (no server framework), React 19 + Vite, zustand, react-markdown + remark-gfm + rehype-highlight, @tanstack/react-virtual, vitest (+ jsdom, @testing-library/react) for every test.

**Spec:** `docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`. Protocol facts: `spikes/stream-json/FINDINGS.md` (#1–#20). Product context: `docs/superpowers/specs/2026-12-06-sennit-overview.md`. Wire-format reference: `spikes/stream-json/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` and `sdk-tools.d.ts` (read only; never import the SDK).

## Global Constraints

- macOS, Linux and Windows are equal targets. CI runs every test on `ubuntu-latest`, `macos-latest`, `windows-latest`.
- No dependency that needs a compiler (no node-gyp). Prebuilt platform binaries pulled by Vite/esbuild/rollup are fine.
- All paths through `node:path`. Path equality goes through `samePath()` (Task 2): case- and slash-insensitive on Windows.
- Spawn `claude` (and every other process) with `shell: false`.
- TypeScript: `erasableSyntaxOnly` (no enums, no namespaces, no parameter properties). Relative imports end in `.ts` / `.tsx`.
- No automated test calls the real Claude. Tests use the fake Claude (Task 7).
- Committed fixtures contain no real account data (emails, organization ids, real session ids).
- The stream-json control protocol is touched only inside `server/claude/`.
- Gate replies: pass-through is an **empty** reply `{}`; never `permissionDecision: "allow"`.
- Constants: `MIN_CLI_VERSION = TESTED_CLI_VERSION = "2.1.337"`; `PreToolUse` matcher `{ timeout: 30, onFailure: "block" }`; sleep after `30` minutes idle; default port `7373`; starter gates (all `ask`): `git push`, `git merge`, `git rebase`, `git reset --hard`.
- Session environment: inherited minus `CLAUDECODE` and every `CLAUDE_CODE_*` not on the pass-through list of user settings (`PASS_THROUGH_ENV` in `server/claude/connection.ts`), plus `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`.
- Store root: `SENNIT_HOME` if set, else `~/.sennit`.
- Permission modes offered: `default`, `acceptEdits`, `plan`, `auto`, `dontAsk` (never `bypassPermissions`).

## Review Focus

1. **Claude dies mid-turn** (crash, kill, startup refusal): the session goes to `error` with the last stderr lines, its open decisions close as withdrawn, and sending a message later resumes it. Test in Task 10.
2. **Huge tool output** (a multi-MB `cat`): the normalized `tool.result` is cut to 64 KiB with `truncated: true`, so the log and UI stay fast. Test in Task 8.
3. **Two tabs answer the same card**: the first wins, the second gets HTTP 409 and the card is gone in both. Test in Task 13.
4. **Sennit restarts while a tab is open**: the old token is refused; the page says "Sennit restarted: open the new link from the terminal" instead of failing silently. Test in Task 15.
5. **ANSI escapes and control characters in Claude-supplied text** (`decision_reason`, notices, stderr): stripped before they reach events. Test in Task 8.

---

## File map

```
.gitattributes  .gitignore  package.json  tsconfig.json  tsconfig.server.json  vite.config.ts  vitest.config.ts
.github/workflows/ci.yml
shared/types.ts                 every type that crosses the server/web boundary
server/
  paths.ts                      sennitHome(), sessionDir(), samePath()
  store/json-file.ts            readJson(), writeJsonAtomic()
  store/settings.ts             defaultSettings(), loadSettings(), saveSettings(), validateSettings()
  store/projects.ts             ProjectStore
  store/session-log.ts          SessionLog (meta.json, events.jsonl, raw.jsonl)
  gates/split-bash.ts           splitBash()
  gates/split-powershell.ts     splitPowerShell()
  gates/engine.ts               evaluateGate(), matchesPattern(), SHELL_TOOLS
  claude/version.ts             MIN_CLI_VERSION, TESTED_CLI_VERSION, compareVersions(), parseVersionOutput()
  claude/binary.ts              resolveClaude()
  claude/kill-tree.ts           killTree()
  claude/sanitize.ts            sanitizeText()
  claude/translate.ts           translateFrame()
  claude/connection.ts          startClaude(), ClaudeConnection, StartupRefused
  sessions/state.ts             deriveState()
  sessions/inbox.ts             Inbox
  sessions/manager.ts           SessionManager
  health.ts                     computeHealth()
  http/security.ts              checkRequest()
  http/sse.ts                   SseHub
  http/routes.ts                createRoutes()
  http/server.ts                startHttpServer()
  instance.ts                   claimInstance(), releaseInstance()
  open-browser.ts               openBrowser()
  cli.ts                        main()
test/fake-claude/fake-claude.mjs   scriptable stand-in for `claude`
test/scenarios/*.json              hand-written scenarios
test/helpers.ts                    tmpHome(), fakeLaunch(), readTranscript()
web/index.html
web/src/main.tsx  web/src/api.ts  web/src/store.ts  web/src/timeline.ts
web/src/components/*.tsx  web/src/styles.css
docs/manual-checks.md           per-release checklist against the real Claude
README.md
```

Tests live next to the code as `*.test.ts(x)`.

---

### Task 1: Repo scaffold, shared types, CI

**Files:**
- Create: `.gitattributes`, `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vitest.config.ts`, `.github/workflows/ci.yml`, `shared/types.ts`, `shared/types.test.ts`
- Modify: `.gitignore` (add `dist/`, `coverage/`)

**Interfaces:**
- Produces: every type in `shared/types.ts`, below. Later tasks import from `../shared/types.ts` (adjust depth).

- [ ] **Step 1: Line endings first.** Create `.gitattributes` with exactly `* text=auto eol=lf`, then run `git add --renormalize .` and commit it alone: `chore: normalize line endings to LF`.

- [ ] **Step 2: package.json and configs.**
  - `package.json`: `"name": "sennit"`, `"type": "module"`, `"private": true` (publishing is out of scope), `"engines": { "node": ">=22.18" }`, `"bin": { "sennit": "dist/server/cli.js" }`, scripts: `"dev:server": "node --watch server/cli.ts --no-open"`, `"dev:web": "vite"`, `"build": "tsc -p tsconfig.server.json && vite build"`, `"typecheck": "tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json"`, `"test": "vitest run"`.
  - Dependencies as listed in Tech Stack; dev: `typescript@^5.8`, `vite`, `@vitejs/plugin-react`, `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/user-event`, `@types/node`, `@types/react`, `@types/react-dom`.
  - `tsconfig.json` (typecheck for `shared server test`): `strict`, `module`/`moduleResolution` `nodenext`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `noEmit`; `web/tsconfig.json` for `web` and `shared`: `moduleResolution: bundler`, `jsx: react-jsx`, `lib: [dom, es2023]`, same strictness. `typecheck` runs both (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p web/tsconfig.json`).
  - `tsconfig.server.json`: includes `server/**/*.ts`, `shared/**/*.ts`, excludes `**/*.test.ts`; `rewriteRelativeImportExtensions: true`, `outDir: dist`, `rootDir: .` (so `bin` is `dist/server/cli.js`).
  - `vitest.config.ts`: `environment: 'node'` by default; `web/**/*.test.tsx` use `jsdom` via `environmentMatchGlobs` (or per-file `// @vitest-environment jsdom`).

- [ ] **Step 3: Write `shared/types.ts`.** These names and shapes are fixed; later tasks depend on them.

```ts
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk'
export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']
export type SendMode = 'next' | 'now' | 'later'
export type ClaudeState = 'running' | 'requires_action' | 'idle'
export type SessionState = 'starting' | 'working' | 'needs_you' | 'done_unread' | 'idle' | 'asleep' | 'error'
export type NoticeLevel = 'info' | 'notice' | 'suggestion' | 'warning' | 'error'

export type AccountInfo = { email?: string; organization?: string; subscriptionType?: string }
export type ModelInfo = { value: string; displayName: string; description?: string; supportedEffortLevels?: string[] }

export type NormalizedEvent =
  | { type: 'session.ready'; claudeSessionId: string; cliVersion: string; account: AccountInfo | null; models: ModelInfo[] }
  | { type: 'session.info'; claudeSessionId: string; model: string; permissionMode: string; cwd: string }
  | { type: 'state'; state: ClaudeState }
  | { type: 'user.message'; id: string; text: string; mode: SendMode }
  | { type: 'user.queue'; id: string; queue: 'queued' | 'started' | 'done' | 'cancelled' }
  | { type: 'assistant.text'; id: string; text: string; parentToolUseId?: string }
  | { type: 'assistant.thinking'; id: string; text: string; parentToolUseId?: string }
  | { type: 'tool.call'; id: string; name: string; input: unknown; parentToolUseId?: string }
  | { type: 'tool.result'; id: string; ok: boolean; content: string; truncated?: boolean }
  | { type: 'task'; taskId: string; toolUseId?: string; kind: string; status: string; description?: string; summary?: string }
  | { type: 'background'; tasks: { id: string; description: string }[] }
  | { type: 'decision.open'; decision: Decision }
  | { type: 'decision.closed'; id: string; how: 'answered' | 'withdrawn' }
  | { type: 'notice'; level: NoticeLevel; text: string; key?: string }
  | { type: 'turn.done'; ok: boolean; error?: string; costUsd?: number }
  | { type: 'session.exited'; code: number | null; reason: string }

export type EventEnvelope = { seq: number; at: string; event: NormalizedEvent }

export type GateAction = 'allow' | 'ask' | 'block'
export type GateRule = { id: string; tool: string; pattern?: string; action: GateAction }
export type GateVerdict = { action: GateAction; rule?: GateRule; unclear?: boolean }

export type DecisionKind = 'permission' | 'gate' | 'question' | 'plan' | 'other'
export type Decision = {
  id: string; sessionId: string; createdAt: string; kind: DecisionKind
  toolName: string; input: Record<string, unknown>; reason?: string
  gateRule?: GateRule
  suggestions?: unknown[]          // Claude's permission_suggestions, returned unchanged
  suggestionLabel?: string         // e.g. "saved to .claude/settings.local.json"; absent = no "always allow"
}
export type DecisionAnswer =
  | { kind: 'allow'; alwaysAllow?: boolean }
  | { kind: 'deny'; message?: string }
  | { kind: 'answers'; answers: Record<string, string> }   // question text -> label; multi-select comma-separated

export type ProjectInfo = { id: string; name: string; path: string; gitRoot?: string; branch?: string }
export type NewSessionDefaults = { model: string; effort?: string; permissionMode: PermissionMode }
export type NewSessionRequest = { projectId: string; cwd: string; model: string; effort?: string; permissionMode: PermissionMode; prompt?: string }
export type SessionSummary = {
  id: string; projectId: string; title: string; cwd: string; model: string; effort?: string
  permissionMode: PermissionMode; claudeSessionId?: string; createdAt: string; lastActiveAt: string
  state: SessionState; openDecisions: number; backgroundTasks: number
  interruptedByShutdown?: boolean; error?: string
}

export type Settings = {
  gates: { personal: GateRule[]; projects: Record<string, GateRule[]> }
  defaults: Record<string, NewSessionDefaults>      // by project id
  notifications: { desktop: boolean }
  sleepAfterMinutes: number
  claudePath: string | null
  cache: { models: ModelInfo[] | null; account: AccountInfo | null; cliVersion: string | null }
}

export type Health = {
  claude: { status: 'ok' | 'newer' | 'too_old' | 'missing'; path?: string; version?: string; message: string }
  account: AccountInfo | null
  store: { path: string; writable: boolean }
}

export type Snapshot = { projects: ProjectInfo[]; sessions: SessionSummary[]; decisions: Decision[]; settings: Settings; health: Health }
export type ServerEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'session.event'; sessionId: string; envelope: EventEnvelope }
  | { type: 'session.updated'; session: SessionSummary }
  | { type: 'session.removed'; sessionId: string }
  | { type: 'projects'; projects: ProjectInfo[] }
  | { type: 'decision.opened'; decision: Decision }
  | { type: 'decision.closed'; id: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'health'; health: Health }
```

- [ ] **Step 4: A smoke test** `shared/types.test.ts`: `expect(PERMISSION_MODES).not.toContain('bypassPermissions')`. Run `npm install && npm test`. Expected: 1 passed. Run `npm run typecheck`. Expected: no errors.

- [ ] **Step 5: CI.** `.github/workflows/ci.yml`: on push and pull_request; matrix `os: [ubuntu-latest, macos-latest, windows-latest]`, Node `22.x` and `24.x`; steps `npm ci`, `npm run typecheck`, `npm test`, `npm run build`.

- [ ] **Step 6: Commit** `chore: scaffold sennit package, shared types and CI`.

---

### Task 2: Paths and atomic JSON files

**Files:** Create `server/paths.ts`, `server/store/json-file.ts`, tests beside them. Create `test/helpers.ts` with `tmpHome(): Promise<{ dir: string; cleanup(): Promise<void> }>` (a fresh `fs.mkdtemp` dir).

**Interfaces:**
- Produces: `sennitHome(env?: NodeJS.ProcessEnv): string`; `sessionDir(home: string, id: string): string`; `samePath(a: string, b: string, platform?: NodeJS.Platform): boolean`; `readJson<T>(file: string, fallback: T): Promise<T>`; `writeJsonAtomic(file: string, value: unknown): Promise<void>`.

- [ ] **Step 1: Failing tests.**
  - `sennitHome({ SENNIT_HOME: '/x' }) === path.resolve('/x')`; without it, `path.join(os.homedir(), '.sennit')`.
  - `samePath('C:\\Repo\\a', 'c:/repo/a/', 'win32') === true`; `samePath('/Repo/a', '/repo/a', 'linux') === false`; trailing separators ignored on all platforms.
  - `writeJsonAtomic` then `readJson` round-trips; it writes a temp file in the same folder and renames (assert no `*.tmp` left behind); parent folders are created.
  - `readJson(missing, fallback)` returns `fallback`; a file with invalid JSON throws an error whose message names the file.
- [ ] **Step 2:** `npx vitest run server/paths server/store/json-file` → FAIL.
- [ ] **Step 3: Implement.** `samePath` normalizes with `path.win32`/`path.posix` per `platform` (default `process.platform`), strips trailing separators, lower-cases on `win32`. `writeJsonAtomic` writes `<file>.<pid>.<random>.tmp` then `fs.rename` (on Windows retry the rename up to 5 times over 100 ms on `EPERM`/`EBUSY`).
- [ ] **Step 4:** run again → PASS.
- [ ] **Step 5: Commit** `feat(store): paths and atomic JSON files`.

---

### Task 3: Settings and projects

**Files:** Create `server/store/settings.ts`, `server/store/projects.ts`, tests beside them.

**Interfaces:**
- Consumes: Task 2.
- Produces: `defaultSettings(): Settings`; `loadSettings(home): Promise<Settings>` (fills missing keys from defaults); `saveSettings(home, s): Promise<void>`; `validateSettings(x: unknown): Settings` (throws `Error` with a readable message). `class ProjectStore { static load(home): Promise<ProjectStore>; list(): ProjectInfo[]; add(path: string): Promise<ProjectInfo>; remove(id: string): Promise<void>; get(id): ProjectInfo | undefined; worktrees(id): Promise<{ path: string; branch?: string }[]> }`.

- [ ] **Step 1: Failing tests.**
  - `defaultSettings().gates.personal.map(r => [r.tool, r.pattern, r.action])` equals `[['shell','git push','ask'],['shell','git merge','ask'],['shell','git rebase','ask'],['shell','git reset --hard','ask']]`; `sleepAfterMinutes === 30`; `notifications.desktop === false`; `claudePath === null`.
  - `validateSettings` rejects an unknown gate action, a rule without `tool`, a non-positive `sleepAfterMinutes`; accepts `defaultSettings()`.
  - `ProjectStore.add(dir)` returns `name` = folder basename, a stable `id`; adding the same folder again with different case/slashes on Windows (use `samePath`) returns the existing project instead of a duplicate (Review Focus, Windows paths).
  - `add` of a missing path or a file rejects with `"Not a folder: <path>"`.
  - In a temp git repo (`git init`, one commit), `add` fills `gitRoot` and `branch`; `worktrees(id)` lists the main worktree (parse `git worktree list --porcelain`). Outside git, `gitRoot` is undefined and `worktrees` returns `[{ path }]`.
  - `remove(id)` drops it from `projects.json` and does not touch the folder.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Files: `<home>/settings.json`, `<home>/projects.json`. Git via `execFile('git', [...], { cwd })`; any git failure means "not a repo". Rule ids: `crypto.randomUUID()`.
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(store): settings with starter gates, and projects`.

---

### Task 4: Session log

**Files:** Create `server/store/session-log.ts`, test beside it.

**Interfaces:**
- Consumes: Task 2.
- Produces: `type SessionMeta = Omit<SessionSummary, 'state' | 'openDecisions' | 'backgroundTasks'> & { lastClaudeState?: ClaudeState; wasWorking?: boolean }`. `class SessionLog { static create(home, meta: SessionMeta): Promise<SessionLog>; static open(home, id): Promise<SessionLog>; static listIds(home): Promise<string[]>; meta: SessionMeta; saveMeta(patch: Partial<SessionMeta>): Promise<void>; append(event: NormalizedEvent): EventEnvelope; readAll(): Promise<EventEnvelope[]>; raw(dir: 'in' | 'out', frame: unknown): void; delete(): Promise<void>; close(): Promise<void> }`. Constant `RAW_LOG_CAP_BYTES = 10 * 1024 * 1024`.

- [ ] **Step 1: Failing tests.**
  - `append` assigns `seq` 1, 2, 3… and an ISO `at`; it returns synchronously and writes are flushed in order; after `close()`, `SessionLog.open(...).readAll()` returns the same envelopes.
  - Reopening an existing log continues `seq` from the last line.
  - A truncated last line (simulated crash) is skipped by `readAll`, not thrown.
  - `raw` writes `{ dir, at, frame }` lines to `raw.jsonl`; once the file passes `RAW_LOG_CAP_BYTES` it is renamed to `raw.1.jsonl` (replacing an older one) and a new file starts.
  - `listIds` lists folders under `<home>/sessions`; `delete()` removes the folder.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** with one `fs.WriteStream` per file (append mode); `meta.json` via `writeJsonAtomic`.
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(store): per-session event log and capped raw log`.

---

### Task 5: Shell splitters (Bash and PowerShell)

**Files:** Create `server/gates/split-bash.ts`, `server/gates/split-powershell.ts`, tests beside them.

**Interfaces:**
- Produces: `type SimpleCommand = { argv: string[] }`; `type SplitResult = { commands: SimpleCommand[]; unclear: 'no' | 'partial' | 'opaque' }`; `splitBash(cmd: string): SplitResult`; `splitPowerShell(cmd: string): SplitResult`.

Rules both splitters follow:
- Quotes are removed from words (`'git' "push"` → `git push`). Escapes per shell (`\` in Bash, backtick in PowerShell).
- Leading wrappers are stripped repeatedly: Bash `sudo` (and its options), `env` (and `VAR=x` args), `command`, `builtin`, `exec`, `nohup`, `time`, `nice` (and `-n N`), `xargs` (and its options); leading `VAR=value` assignments.
- A program word containing an unquoted expansion (`$X`, `${X}`, `` `x` ``, `$(x)`) → that command is dropped and `unclear` is at least `'partial'`.
- Unbalanced quotes or brackets → return what was parsed with `unclear: 'partial'`.

Bash specifics: split on `;`, `&&`, `||`, `|`, `|&`, `&`, newlines; recurse into `$( … )`, backticks and `( … )`; `bash|sh|zsh|dash -c '<literal>'` → recurse into the literal (with an expansion inside → `'partial'`); `eval` → `'partial'`; a heredoc piped into a shell (`bash <<EOF`) → `'partial'`.
PowerShell specifics: split on `;`, `|`, `&&`, `||`, newlines; `& 'prog' args` (call operator) → `prog args`; recurse into `$( … )` and `{ … }` script blocks; `Invoke-Expression`/`iex`/`Start-Process` → `'partial'`; `powershell|pwsh [-NoProfile…] -Command|-c '<literal>'` → recurse; `-EncodedCommand|-enc|-e|-ec <b64>` → `'opaque'`; `cmd /c …` → `'partial'`.

- [ ] **Step 1: Failing tests**: one table-driven test per splitter (`it.each`) with these rows and the expected `argv` lists / `unclear`:
  - Bash: `git push` → `[['git','push']]`; `cd x && git push origin main` → `[['cd','x'],['git','push','origin','main']]`; `FOO=1 sudo -E git push` → `[['git','push']]`; `echo $(git push)` → contains `['git','push']`; `bash -c 'git push'` → contains `['git','push']`; `bash -c "git $ACTION"` → `unclear:'partial'`; `eval "git push"` → `'partial'`; `$GIT push` → `'partial'`, no command with program `$GIT`; `ls | xargs git push` → contains `['git','push']`; `echo "a && git push"` → `[['echo','a && git push']]` (quoted operators do not split); `git push 'unterminated` → `'partial'`.
  - PowerShell: `git push; Write-Host done` → `[['git','push'],['Write-Host','done']]`; `& 'C:\\Program Files\\Git\\cmd\\git.exe' push` → `[['C:\\Program Files\\Git\\cmd\\git.exe','push']]`; `iex 'git push'` → `'partial'`; `pwsh -NoProfile -Command "git push"` → contains `['git','push']`; `powershell -enc ZwBpAHQA` → `'opaque'`; ``Write-Host `"x`" ; git merge`` → contains `['git','merge']`; `cmd /c git push` → `'partial'`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** each as a small hand-written tokenizer (characters → words and operators, tracking quotes and bracket depth), then a pass that splits on operators and strips wrappers. No parser dependency.
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(gates): Bash and PowerShell command splitters`.

---

### Task 6: Gate engine

**Files:** Create `server/gates/engine.ts`, test beside it.

**Interfaces:**
- Consumes: Task 5, `GateRule`/`GateVerdict` from Task 1.
- Produces: `SHELL_TOOLS: Record<string, 'bash' | 'powershell' | 'both'>` = `{ Bash: 'bash', PowerShell: 'powershell', Monitor: 'both' }`; `matchesPattern(cmd: SimpleCommand, pattern: string): boolean`; `effectiveRules(personal: GateRule[], project: GateRule[]): GateRule[]`; `evaluateGate(call: { toolName: string; toolInput: unknown }, rules: GateRule[]): GateVerdict`.

Semantics (from the spec's Tool gates section):
- `effectiveRules`: a project rule with the same `tool` and `pattern` (pattern compared after trimming and collapsing spaces) replaces the personal one; all other rules from both lists apply.
- A rule's `tool` matches `toolName` exactly, or by prefix when it ends in `*`, or `shell` matches any key of `SHELL_TOOLS`. `pattern` is only used for shell tools; a non-shell rule with a pattern is ignored (validation in Task 3 should already prevent it; add that rule to `validateSettings` here if missing).
- Shell tools: split `toolInput.command` with the splitter(s) named in `SHELL_TOOLS` (`both` = union of both results, worst `unclear`). A rule matches if any simple command matches its pattern.
- `matchesPattern`: the pattern's first word is the program: compare to `path.basename(argv[0])` lower-cased with a trailing `.exe`, `.cmd` or `.bat` removed. The remaining pattern words must appear in the remaining argv **in order as a subsequence** (so `git -C ../x push origin` matches `git push`; `git log --grep push` also matches, which is accepted: it errs toward asking). A short-flag pattern word like `-rf` matches when every letter appears among the command's single-dash short flags (`-fr`, `-r -f`). A long flag matches exactly or as `--flag=value`.
- Unclear: for `'partial'`, any `ask`/`block` rule whose program word appears as a whole word (case-insensitive) anywhere in the raw command applies as `ask`; for `'opaque'`, every shell `ask`/`block` rule applies as `ask`. The verdict carries `unclear: true`.
- Strictest wins across all matches: `block` > `ask` > `allow`; no match → `{ action: 'allow' }`. The returned `rule` is the one that decided.

- [ ] **Step 1: Failing tests** (table): starter rules + `git push origin main` → `ask` with rule pattern `git push`; `npm test` → `allow`, no rule; personal `git push: ask` + project `git push: allow` → `allow`; personal `git push: ask` + project `git push --force: block` with command `git push --force` → `block`; `rm -fr /tmp/x` vs rule `rm -rf: block` → `block`; `C:\\Git\\cmd\\GIT.EXE push` → `ask`; Bash `eval "$(echo git push)"` → `ask` with `unclear: true`; PowerShell `-enc …` with rule `git merge: block` → `ask`, `unclear: true`; tool `WebFetch` rule `{tool:'WebFetch', action:'block'}` → `block`; rule `{tool:'mcp__github__*', action:'ask'}` with `mcp__github__create_issue` → `ask`; `Monitor` with a PowerShell-only form (`& git push`) → `ask`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Pure functions, no I/O.
- [ ] **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(gates): gate engine with project overrides and fail-toward-ask`.

---

### Task 7: Fake Claude

**Files:** Create `test/fake-claude/fake-claude.mjs` (plain JS, no imports outside `node:`), `test/fake-claude/fake-claude.test.ts`, `test/scenarios/hello.json`; extend `test/helpers.ts` with `fakeLaunch(scenario: string, extra?): { command: string; prefixArgs: string[]; env: Record<string,string> }` and `readTranscript(file): Promise<any[]>`.

**Interfaces:**
- Produces: the scenario format below, used by Tasks 9, 10, 13 and 21.

The fake is run as `node fake-claude.mjs <claude args…>` with env `FAKE_CLAUDE_SCENARIO=<path>` and `FAKE_CLAUDE_TRANSCRIPT=<path>`. It appends `{ argv, env: { CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, CLAUDECODE } }` and then every frame it **receives** to the transcript (one JSON line each). Scenario:

```json
{
  "initialize": { "hook_on_failure_supported": true, "hooks_applied": true, "claude_code_version": "2.1.337",
                  "account": { "email": "test@example.invalid" }, "models": [] },
  "sessionId": "fake-session-1",
  "steps": [
    { "expect": "user" },
    { "emit": { "type": "system", "subtype": "session_state_changed", "state": "running" } },
    { "hook": { "tool_name": "Bash", "tool_input": { "command": "git push" }, "tool_use_id": "tu1" }, "as": "h1" },
    { "canUseTool": { "tool_name": "Bash", "input": { "command": "git push" }, "tool_use_id": "tu1" }, "as": "p1" },
    { "expect": "interrupt" },
    { "cancel": "p1" },
    { "sleep": 50 },
    { "stderr": "boom" },
    { "exit": 1 }
  ]
}
```

- First stdin line must be `control_request/initialize`; the fake replies `control_response` success with `initialize` merged in, then emits `system/init` (`session_id`, `model` from `--model`, `cwd`, `permissionMode`). If `--resume <id>` is in argv, `sessionId` is that id.
- `emit`: writes the frame, adding `session_id` and `uuid` if absent.
- `hook`: sends `control_request` `{ subtype: 'hook_callback', callback_id: 'gate', input: { hook_event_name: 'PreToolUse', ... } }` and waits for the matching `control_response`; `canUseTool`: sends `{ subtype: 'can_use_tool', ... }` and waits. `as` names the request so `cancel` can send `control_cancel_request` for it. A step's wait never blocks reading stdin.
- `expect: "user"` waits for the next `type: "user"` frame; `expect: "interrupt"` waits for `control_request/interrupt` and replies `{ still_queued: [] }`.
- After the last step: if not exited, wait for stdin EOF, then exit 0. Every `user` frame carrying a `uuid` gets `command_lifecycle` `queued` immediately.

- [ ] **Step 1: Failing test**: spawn the fake on `hello.json` (`expect user`, emit assistant text "hi", emit `result` success) through a tiny inline driver, send initialize and one user frame; assert the frames read back include the initialize reply with `hook_on_failure_supported: true`, `system/init` with `session_id: "fake-session-1"`, the text "hi" and a `result`; assert the transcript's first line has the argv.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `test: scriptable fake Claude for protocol tests`.

---

### Task 8: Frame translation and sanitizing

**Files:** Create `server/claude/sanitize.ts`, `server/claude/translate.ts`, tests beside them.

**Interfaces:**
- Produces: `sanitizeText(s: string): string` (strips ANSI escape sequences and C0 control characters except `\n` and `\t`); `MAX_TOOL_RESULT_CHARS = 65536`; `translateFrame(frame: any): NormalizedEvent[]` (pure; stdout frames only, never `control_*`).

Mapping (exact):
| Frame | Events |
|---|---|
| `system/init` | `session.info` from `session_id`, `model`, `permissionMode`, `cwd` |
| `system/session_state_changed` | `state` |
| `command_lifecycle` | `user.queue` (`command_uuid`, `state` mapped `completed`→`done`) |
| `assistant` | per content block, in order: `text`→`assistant.text` (id `<frame.uuid>:<index>`), `thinking`→`assistant.thinking` (`block.thinking ?? ''`), `tool_use`→`tool.call` (id = block id); all carry `parent_tool_use_id` as `parentToolUseId` when non-null |
| `user` with `tool_result` blocks | `tool.result` per block: `ok = !is_error`, content flattened (string as is; arrays: text blocks joined by `\n`, other blocks as `[image]`/`[<type>]`), truncated to `MAX_TOOL_RESULT_CHARS` with `truncated: true` |
| `user` with `isReplay` or `isSynthetic` and text | `notice` level `info`, text with `<local-command-stdout>` tags removed |
| `user` (our own echoed message) | nothing (the manager records sent messages) |
| `system/task_started` / `task_progress` / `task_updated` / `task_notification` | `task` with `taskId`, `toolUseId` (`tool_use_id`), `kind` (`task_type ?? 'agent'`), `status` (`started` / `progress` / `patch.status` / `status`), `description`, `summary` |
| `system/background_tasks_changed` | `background` (`task_id`→`id`) |
| `system/notification` | `notice` (`priority` `high`/`immediate` → `warning`, else `notice`), `key` |
| `system/informational` | `notice` with its `level` |
| `system/status` | `status: 'compacting'` → `notice` info "Compacting the conversation…"; `compact_result: 'failed'` → `notice` warning with `compact_error` |
| `system/api_retry` | `notice` info "Retrying the API request…" |
| `system/plugin_install` with `status: 'failed'` | `notice` warning "Plugin <name> failed to install: <error>" |
| `result` | `turn.done` `{ ok: subtype === 'success', error: subtype !== 'success' ? subtype : undefined, costUsd: total_cost_usd }` |
| anything else | `[]` |

All text going into `notice`, `tool.result` content and `assistant.*` passes `sanitizeText` (assistant text: ANSI only, keep markdown).

- [ ] **Step 1: Failing tests**: one test per table row using minimal hand-written frames (shapes from FINDINGS and `sdk.d.ts`); plus `sanitizeText('\u001b[31mred\u001b[0m\u0007')` → `'red'`; a 200 000-char tool result → content length 65 536 and `truncated: true` (Review Focus 2); a `notification` with ANSI in `text` arrives clean (Review Focus 5).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(claude): translate stream-json frames to normalized events`.

---

### Task 9: Binary, versions, process trees, and the Claude connection

**Files:** Create `server/claude/version.ts`, `server/claude/binary.ts`, `server/claude/kill-tree.ts`, `server/claude/connection.ts`, tests beside them; scenarios `test/scenarios/{gate.json,question.json,refuse-no-block.json,old-version.json,cancel.json,crash.json}`.

**Interfaces:**
- Consumes: Tasks 6 (`GateVerdict`), 7, 8.
- Produces:
  - `MIN_CLI_VERSION`, `TESTED_CLI_VERSION` (`"2.1.337"`); `compareVersions(a, b): -1 | 0 | 1`; `parseVersionOutput(stdout: string): string | null` (`"2.1.337 (Claude Code)"` → `"2.1.337"`).
  - `resolveClaude(configured: string | null): Promise<{ command: string; version: string } | { error: string }>` (configured path, else `where.exe claude` picking the `.exe` line on Windows / `which claude` elsewhere; then `<command> --version`).
  - `killTree(pid: number): Promise<void>` (`taskkill /PID <pid> /T /F` on Windows; elsewhere `process.kill(-pid, 'SIGTERM')`, then `SIGKILL` after 2 s if still alive).
  - `type ClaudeLaunch = { command: string; prefixArgs?: string[]; cwd: string; model: string; effort?: string; permissionMode: PermissionMode; resumeId?: string; baseEnv?: NodeJS.ProcessEnv }`.
  - `type GateFn = (call: { toolName: string; toolInput: unknown; toolUseId: string; agentId?: string }) => GateVerdict`.
  - `class StartupRefused extends Error { reason: 'hooks_not_guaranteed' | 'cli_too_old' | 'exited'; detail: string }`.
  - `startClaude(launch: ClaudeLaunch, deps: { gate: GateFn; onEvent(e: NormalizedEvent): void; onRaw?(dir: 'in' | 'out', frame: unknown): void; sessionId: string }): Promise<ClaudeConnection>` — resolves after a valid `initialize` reply, having emitted `session.ready`.
  - `interface ClaudeConnection { readonly pid: number; readonly info: { claudeSessionId: string; cliVersion: string; account: AccountInfo | null; models: ModelInfo[] }; send(id: string, text: string, mode: SendMode): void; cancelMessage(id: string): Promise<void>; interrupt(): Promise<void>; answer(decisionId: string, answer: DecisionAnswer): void; stop(graceMs?: number): Promise<void>; readonly exited: Promise<{ code: number | null; stderrTail: string }> }`.

Behaviour:
- Args: `-p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode <m> --model <model>`, plus `--effort <e>` and `--resume <id>` when given. `spawn(command, [...prefixArgs, ...args], { cwd, shell: false, detached: process.platform !== 'win32', stdio: 'pipe', env })` with env per Global Constraints.
- First frame: `initialize` with `hooks: { PreToolUse: [{ hookCallbackIds: ['gate'], timeout: 30, onFailure: 'block' }] }`. Refuse (stop the child, reject `StartupRefused`) when the reply lacks `hook_on_failure_supported === true` or `hooks_applied === true` (`hooks_not_guaranteed`), or `claude_code_version < MIN_CLI_VERSION` (`cli_too_old`). If the child exits before replying: `exited` with the stderr tail (last 2 KiB, sanitized).
- `hook_callback` with `PreToolUse`: call `deps.gate`. `allow` → reply `{}`; `ask` → `{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sennit gate: <pattern or tool>' } }` and remember `tool_use_id → rule`; `block` → `permissionDecision: 'deny'` with reason `Blocked by your Sennit gate "<tool> <pattern>". Do not retry; ask the user.` (`unclear` adds "Sennit could not read this command with confidence."). Other hook events → `{}`.
- `can_use_tool` → `decision.open` with a fresh `randomUUID()` id mapped to the `request_id`. Kind: `AskUserQuestion` → `question`; `ExitPlanMode` → `plan`; remembered gate `tool_use_id` → `gate` (with `gateRule`); else `permission`. `reason` = sanitized `decision_reason`. `suggestions` = `permission_suggestions` unless `suppress_always_allow_rule`; `suggestionLabel` from the first suggestion's `destination` (`localSettings` → "saved to .claude/settings.local.json", `projectSettings` → ".claude/settings.json", `userSettings` → "~/.claude/settings.json", `session` → "for this session").
- `elicitation` control requests → `decision.open` kind `other`; any answer replies `{ action: 'decline' }`. Other unknown control requests → error response `Sennit does not support <subtype>` plus a `notice` warning.
- `answer` mapping: `allow` → `{ behavior: 'allow', updatedInput: input, updatedPermissions: alwaysAllow ? suggestions : undefined }`; `deny` → `{ behavior: 'deny', message: message || 'The user denied this in Sennit.' }`; `answers` → `{ behavior: 'allow', updatedInput: { ...input, answers } }`. Then emit `decision.closed` `answered`. Unknown or already-closed ids throw `Error('decision not open')`.
- `control_cancel_request` for an open decision → `decision.closed` `withdrawn`. On process exit, every open decision → `withdrawn`, then `session.exited`.
- `send` writes `{ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid: id, priority: mode }`. `cancelMessage` → `cancel_async_message`. `interrupt` → `interrupt` request, resolves on its reply.
- `stop(graceMs = 3000)`: end stdin; if not exited after `graceMs`, `killTree(pid)`.
- Every frame in and out goes to `onRaw`; stdout frames go through `translateFrame` to `onEvent`.

- [ ] **Step 1: Failing unit tests** for `compareVersions`, `parseVersionOutput`, and `resolveClaude` with a configured path pointing at a tiny script that prints `2.1.337 (Claude Code)` (`node` script on all platforms via `prefixArgs`-free path: write a `.cmd` on Windows, a `#!/usr/bin/env node` file with mode 755 elsewhere).
- [ ] **Step 2: Failing connection tests against the fake**:
  - `gate.json`: gate returns `ask` for `git push` → the fake's transcript holds a hook reply with `permissionDecision: 'ask'`; the following `canUseTool` for `tu1` opens a decision with `kind: 'gate'` and the rule; `answer(id, { kind: 'allow' })` → transcript has `behavior: 'allow'` with the original input.
  - Gate `allow` → transcript hook reply is exactly `{}` (never `permissionDecision: 'allow'`).
  - Gate `block` → reply has `permissionDecision: 'deny'` and the rule text.
  - `question.json`: `AskUserQuestion` → `kind: 'question'`; answering `{ answers: { 'Colour?': 'Red, Blue' } }` → `updatedInput.answers` equals it.
  - Permission with `permission_suggestions: [{ type: 'addRules', destination: 'localSettings', ... }]` → `suggestionLabel` "saved to .claude/settings.local.json"; `alwaysAllow: true` returns the suggestions unchanged as `updatedPermissions`; with `suppress_always_allow_rule: true` → no `suggestions`.
  - `refuse-no-block.json` (`hook_on_failure_supported` missing) → rejects `StartupRefused` `hooks_not_guaranteed`, child exited. `old-version.json` (`2.1.300`) → `cli_too_old`.
  - `cancel.json` → `decision.closed` `withdrawn`.
  - `crash.json` (stderr "boom", exit 1 while a decision is open) → `decision.closed` `withdrawn`, then `session.exited` `{ code: 1 }`, `exited.stderrTail` contains `boom`.
  - Transcript argv contains `--resume fake-session-9` when `resumeId` is set, and `--effort high` when set; transcript env has `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1'` and no `CLAUDECODE` even when the test process sets it.
  - `stop()` on a fake that ignores EOF (scenario `{ "sleep": 60000 }`) kills it within `graceMs + 3 s`, on every OS.
- [ ] **Step 3:** run → FAIL. **Step 4:** implement. **Step 5:** run → PASS.
- [ ] **Step 6: Commit** `feat(claude): connection with fail-closed gates, decisions and process control`.

---

### Task 10: Session states, inbox and session manager

**Files:** Create `server/sessions/state.ts`, `server/sessions/inbox.ts`, `server/sessions/manager.ts`, tests beside them; scenarios as needed (`turn.json`, `background.json`, `crash-midturn.json`).

**Interfaces:**
- Consumes: Tasks 3, 4, 9.
- Produces:
  - `deriveState(s: { hasProcess: boolean; starting: boolean; error?: string; claudeState?: ClaudeState; openDecisions: number; unread: boolean }): SessionState` — order: `error` > `starting` > `asleep` (no process) > `needs_you` (open decisions) > `working` (`running` or `requires_action`) > `done_unread` > `idle`.
  - `class Inbox { open(d: Decision, answer: (a: DecisionAnswer) => void): void; close(id: string): void; answer(id: string, a: DecisionAnswer): void /* throws InboxGone if not open */; list(): Decision[] /* oldest first */; countFor(sessionId: string): number }`; `class InboxGone extends Error {}`.
  - `class SessionManager { constructor(deps: { home: string; projects: ProjectStore; settings(): Settings; saveCache(c: Settings['cache']): Promise<void>; claudeCommand(): Promise<{ command: string; prefixArgs?: string[]; env?: Record<string, string> }>; inbox: Inbox; broadcast(e: ServerEvent): void; start?: typeof startClaude }); load(): Promise<void>; list(): SessionSummary[]; get(id): SessionSummary | undefined; events(id): Promise<EventEnvelope[]>; create(req: NewSessionRequest): Promise<SessionSummary>; send(id, text, mode: SendMode): string; cancelMessage(id, messageId): Promise<void>; interrupt(id): Promise<void>; markViewed(id): void; rename(id, title): Promise<void>; remove(id): Promise<void>; tick(now: number): Promise<void>; workingCount(): number; shutdown(): Promise<void> }`.

Behaviour (spec: Sessions, Lifetime and resume, Typing and steering):
- Launching: `ClaudeLaunch` gets `command`/`prefixArgs` from `claudeCommand()` and `baseEnv = { ...process.env, ...env }` (the connection then strips `CLAUDECODE`/`CLAUDE_CODE_*`), so the fake's `FAKE_CLAUDE_*` variables reach it in tests. In production `claudeCommand()` wraps `resolveClaude(settings().claudePath)` and throws its error text.
- `create`: writes meta (title = first 60 chars of the prompt's first line, else "New session"), saves the request's model/effort/mode as that project's defaults, broadcasts `session.updated` in `starting`, starts Claude in the background, and if `prompt` is given calls `send(prompt, 'next')`.
- `send` works in any state: appends `user.message` (and broadcasts it) immediately with a new uuid; if no live connection, queues it and wakes the session (`resumeId = meta.claudeSessionId`); queued messages flush in order once ready. Returns the message id.
- Every connection event: append to the log, broadcast `session.event`, update derived fields (`claudeState`, `background`, unread on `turn.done`, `claudeSessionId` on `session.ready`/`session.info`), broadcast `session.updated` when the summary changes. `decision.open` → `inbox.open(...)` + `decision.opened`; `decision.closed` → `inbox.close` + `decision.closed`. `session.ready` → `saveCache({ models, account, cliVersion })`.
- Start refused or crash: `error` set to the refusal detail or `Claude stopped unexpectedly: <stderrTail>`; state `error`; the next `send` clears `error` and resumes (Review Focus 1).
- `tick(now)`: a live session goes to sleep (`stop()`, no error) when `claudeState === 'idle'`, no background tasks, no open decisions, and `now - lastActiveAt >= sleepAfterMinutes`.
- `load()`: every stored session comes back `asleep`; one whose meta says `wasWorking` gets `interruptedByShutdown: true` (cleared on next send).
- `shutdown()`: sets `wasWorking` for working sessions, stops all connections in parallel; open decisions close as withdrawn via the connections' exit handling.

- [ ] **Step 1: Failing tests**:
  - `deriveState` table covering each precedence step.
  - `Inbox`: `list` oldest first; `answer` on a closed id throws `InboxGone`; `countFor` counts per session.
  - Manager with the fake (`start` defaults to `startClaude`; `claudeCommand` returns `fakeLaunch(...)`): create with a prompt → summary goes `starting` → `working` → `done_unread`; `markViewed` → `idle`; events log holds `user.message` then the fake's text; `settings.defaults[projectId]` updated.
  - Send while `starting` queues and flushes after ready (fake transcript shows the user frame after initialize).
  - Shutdown then a new manager's `load()` → `asleep`; `send` resumes with `--resume fake-session-1` in the fake's argv.
  - `crash-midturn.json` → state `error`, the open decision gone from `inbox.list()`, `error` contains the stderr text; a following `send` restarts with `--resume` (Review Focus 1).
  - `tick` with a clock 31 minutes later sleeps an idle session; does not sleep one with `background` tasks or an open decision.
  - `workingCount()` counts `working` and `needs_you`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(sessions): manager, inbox, lifecycle, sleep and resume`.

---

### Task 11: Health

**Files:** Create `server/health.ts`, test beside it.

**Interfaces:**
- Consumes: Tasks 3, 9.
- Produces: `computeHealth(deps: { home: string; settings: Settings; resolve?: typeof resolveClaude }): Promise<Health>`.

- [ ] **Step 1: Failing tests** with a stubbed `resolve`: missing → `status: 'missing'`, message "Claude Code was not found. Install it or set its path in Settings."; `2.1.300` → `too_old`, message names `MIN_CLI_VERSION`; `2.1.337` → `ok`; `2.2.0` → `newer`, message "Newer than the version Sennit was tested with (2.1.337)." `account` comes from `settings.cache.account`. `store.writable` is false for a read-only folder (skip that assertion on Windows if the folder can't be made read-only).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: health check for Claude Code, account and store`.

---

### Task 12: HTTP security and SSE hub

**Files:** Create `server/http/security.ts`, `server/http/sse.ts`, tests beside them.

**Interfaces:**
- Produces: `checkRequest(req: { method: string; url: string; headers: Record<string, string | string[] | undefined> }, ctx: { port: number; token: string; devOrigin?: string }): { ok: true } | { ok: false; status: 401 | 403 | 415; message: string }`; `class SseHub { constructor(snapshot: () => Snapshot, heartbeatMs?: number); attach(res: http.ServerResponse): void; broadcast(e: ServerEvent): void; closeAll(): void; get size(): number }`.

Rules: `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (else 403). For `/api/*`: token from header `x-sennit-token`, or query `t` only for `GET /api/events` (else 401). If `Origin` is present it must be `http://127.0.0.1:<port>`, `http://localhost:<port>` or `devOrigin` (else 403). `POST` needs `content-type: application/json` (else 415). Static files need only the Host check. Token comparison uses `crypto.timingSafeEqual`.

- [ ] **Step 1: Failing tests**: a table for `checkRequest` (good request; wrong host `evil.com:7373` → 403; missing token → 401; token in query for a POST → 401; `Origin: http://evil.com` → 403; dev origin allowed only when configured; POST `text/plain` → 415; static `/assets/x.js` without token → ok). `SseHub`: attaching a fake response writes `retry: 2000` then `data: {"type":"snapshot",...}`; `broadcast` reaches every attached response; a closed response is removed; heartbeat comment `: ping` written at `heartbeatMs`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(http): request security checks and SSE hub`.

---

### Task 13: HTTP routes and server

**Files:** Create `server/http/routes.ts`, `server/http/server.ts`, tests beside them.

**Interfaces:**
- Consumes: Tasks 3, 10, 11, 12.
- Produces: `startHttpServer(opts: { port: number; token: string; staticDir: string | null; devOrigin?: string; app: App }): Promise<{ port: number; close(): Promise<void> }>` (tries `port`, falls back to `0` on `EADDRINUSE`); `type App = { manager: SessionManager; projects: ProjectStore; inbox: Inbox; hub: SseHub; getSettings(): Settings; setSettings(s: Settings): Promise<void>; refreshHealth(): Promise<Health>; quit(): void }`.

Routes (all JSON; body limit 1 MiB → 413; unknown → 404; handler errors → 400 with `{ error }`):
| Method + path | Body | Result |
|---|---|---|
| `GET /api/events` | | SSE (`hub.attach`) |
| `GET /api/sessions/:id/events` | | `EventEnvelope[]` |
| `POST /api/projects` | `{ path }` | `ProjectInfo`; broadcasts `projects` |
| `POST /api/projects/:id/remove` | | `{}` |
| `GET /api/projects/:id/worktrees` | | `{ path, branch? }[]` |
| `POST /api/sessions` | `NewSessionRequest` | `SessionSummary` |
| `POST /api/sessions/:id/send` | `{ text, mode }` | `{ messageId }` |
| `POST /api/sessions/:id/cancel-message` | `{ messageId }` | `{}` |
| `POST /api/sessions/:id/interrupt` | | `{}` |
| `POST /api/sessions/:id/viewed` | | `{}` |
| `POST /api/sessions/:id/rename` | `{ title }` | `{}` |
| `POST /api/sessions/:id/delete` | | `{}`; broadcasts `session.removed` |
| `POST /api/decisions/:id/answer` | `DecisionAnswer` | `{}`; `InboxGone` → **409** `{ error: 'already answered or withdrawn' }` |
| `POST /api/settings` | `Settings` | `Settings` after `validateSettings`; broadcasts `settings` |
| `POST /api/health/refresh` | | `Health`; broadcasts `health` |
| `POST /api/quit` | `{ confirm?: boolean }` | `409 { working: n }` if `workingCount() > 0` and not `confirm`; else `{}` then `quit()` |

Static: when `staticDir` is set, serve files from it with correct content types; unknown non-API paths serve `index.html`; never serve outside `staticDir` (reject `..` after decoding).

- [ ] **Step 1: Failing tests** (real server on port 0, a manager with the fake): `GET /` returns HTML; full flow `POST /api/projects` → `POST /api/sessions` with prompt → the SSE stream (read with `fetch` + a reader) yields `snapshot`, then `session.updated`, `session.event` text from the fake. Two concurrent answers to the same decision → one `200`, one `409`, and the SSE stream shows one `decision.closed` (Review Focus 3). `POST /api/quit` with a working session → 409 `{ working: 1 }`; with `confirm` → 200 and `quit` called. Path traversal `GET /..%2fpackage.json` → 404.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(http): API routes and static server`.

---

### Task 14: Instance lock, browser opening, CLI

**Files:** Create `server/instance.ts`, `server/open-browser.ts`, `server/cli.ts`, tests for `instance.ts` and the CLI's argument parsing.

**Interfaces:**
- Consumes: everything server-side.
- Produces: `claimInstance(home, info: { pid: number; port: number; token: string }): Promise<{ claimed: true } | { claimed: false; existing: { pid; port; token } }>` (a `server.json` naming a live pid wins; a dead pid is replaced; file written with mode `0o600` on POSIX); `releaseInstance(home): Promise<void>`; `openBrowser(url): void` (`open` on macOS, `xdg-open` on Linux, `rundll32 url.dll,FileProtocolHandler <url>` on Windows; detached, ignore errors); `parseArgs(argv: string[]): { port: number; open: boolean; devOrigin?: string }` (`--port N`, `--no-open`, `--dev-origin URL`; default port 7373).

`main()`:
1. `home = sennitHome()`; load settings and projects; `token = randomBytes(24).toString('base64url')`.
2. Start the HTTP server (static dir = `dist/web` next to the compiled `cli.js`, or `null` when it doesn't exist, as in dev); then `claimInstance`. If another live instance exists: print its URL, open the browser on it, close this server and exit 0.
3. `manager.load()`; health once; `setInterval(() => manager.tick(Date.now()), 60_000)`.
4. Print `Sennit is running at http://127.0.0.1:<port>/?t=<token>`; open the browser unless `--no-open`.
5. SIGINT: if `workingCount() > 0` and no SIGINT in the last 10 s, print `<n> sessions are working; press Ctrl+C again to stop them.` and return; otherwise shut down. Shutdown (also from `/api/quit`): `manager.shutdown()`, `hub.closeAll()`, `releaseInstance`, exit 0.

- [ ] **Step 1: Failing tests**: `claimInstance` claims on an empty home; a second claim with a live pid (`process.pid`) returns `claimed: false` with the first info; a `server.json` with a dead pid (spawn and wait for a short-lived `node -e ""`, use its pid) is replaced. `parseArgs` defaults and flags.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Manual check**: `npm run build`, `SENNIT_HOME=<tmp> node dist/server/cli.js --no-open` prints the URL; a second run prints the same URL and exits; Ctrl+C stops it and `server.json` is gone.
- [ ] **Step 6: Commit** `feat: sennit command with single instance and graceful quit`.

---

### Task 15: Web scaffold: API client, store, layout A shell, health strip

**Files:** Create `web/index.html`, `vite.config.ts` (root `web`, build to `dist/web`, dev proxy `/api` → `http://127.0.0.1:7373`), `web/src/main.tsx`, `web/src/api.ts`, `web/src/store.ts`, `web/src/components/App.tsx`, `web/src/components/HealthStrip.tsx`, `web/src/styles.css`, tests `web/src/api.test.ts`, `web/src/store.test.ts`, `web/src/components/App.test.tsx`.

**Interfaces:**
- Consumes: `shared/types.ts`, Task 13's routes.
- Produces:
  - `api.ts`: `initToken(location: Location, storage: Storage): string | null` (reads `?t=`, stores it in `sessionStorage` under `sennit.token`, removes it from the URL with `history.replaceState`); `post<T>(path: string, body?: unknown): Promise<T>` (header `x-sennit-token`; non-2xx throws `ApiError { status, message }`); `get<T>(path)`; `connectEvents(onEvent: (e: ServerEvent) => void, onStatus: (s: 'open' | 'lost' | 'restarted') => void): () => void` (EventSource on `/api/events?t=…`; reconnects; if a reconnect gets 401 → `'restarted'`).
  - `store.ts`: zustand store `useSennit` with `{ projects, sessions: Record<string, SessionSummary>, decisions: Decision[], settings, health, events: Record<string, EventEnvelope[]>, selectedSessionId: string | null, view: 'main' | 'settings', connection: 'connecting' | 'open' | 'lost' | 'restarted' }` and a pure reducer `applyServerEvent(state, e: ServerEvent): Partial<State>` (snapshot replaces all; `session.event` appends to `events[sessionId]` only if that session's events are loaded and `seq` is new; `decision.closed` removes the card).
  - `App.tsx`: layout A as three independent regions `<StreamList/> <Conversation/> <Inbox/>` inside a CSS grid; the regions read only from the store (no props from `App`), so other layouts can rearrange them later. Until Tasks 16–19 land, each region is a placeholder component in its own file.
  - `HealthStrip.tsx`: hidden when `health.claude.status === 'ok'` and the store is writable; otherwise one line with the message and a "Check again" button (`POST /api/health/refresh`).

- [ ] **Step 1: Failing tests**: `initToken` takes `t` from the URL, stores it, strips it, and falls back to `sessionStorage` on reload; `applyServerEvent` table (snapshot; duplicate `seq` ignored; events for an unloaded session ignored; `decision.closed`); App renders the three regions; with `connection: 'restarted'` the page shows exactly "Sennit restarted: open the new link from the terminal." (Review Focus 4); with `connection: 'lost'` a "Reconnecting…" bar.
- [ ] **Step 2:** FAIL. **Step 3:** implement. Visual direction: follow `.superpowers/brainstorm/` `main-layout.html` (layout A) for proportions and tone; use frontend-design judgement for details.
- [ ] **Step 4:** PASS. `npm run build` succeeds and the built page loads from `node dist/server/cli.js`.
- [ ] **Step 5: Commit** `feat(web): API client, store and layout A shell`.

---

### Task 16: Stream list, projects and new-session form

**Files:** Create `web/src/components/StreamList.tsx`, `StatusDot.tsx`, `AddProject.tsx`, `NewSessionForm.tsx`, tests beside them.

**Interfaces:**
- Consumes: store, `post`/`get`.
- Produces: nothing new for later tasks (selecting a session sets `selectedSessionId`, loads `GET /api/sessions/:id/events` into `events[id]` if not loaded, and posts `/viewed`).

Behaviour: projects in order added, each with its sessions newest-active first; a session row shows `StatusDot` (colours/labels per state: working, needs you, done (unread), idle, asleep, starting, error), its title, and "interrupted when Sennit stopped" when flagged. Rename and delete via a row menu (delete asks to confirm). The list header holds a settings gear (`view = 'settings'`) and **Quit**: it posts `/api/quit`; on 409 it asks "<n> sessions are working. Stop them and quit?" and re-posts with `confirm: true`; after quitting the page shows "Sennit has stopped." "Add project": a path field; server errors shown inline. "New session" under each project: working folder select (`GET /api/projects/:id/worktrees`), model select (from `settings.cache.models` when present, else `default`, `opus`, `sonnet`, `haiku`), effort select (from the chosen model's `supportedEffortLevels`, hidden when none), permission mode (from `PERMISSION_MODES`), optional first prompt; prefilled from `settings.defaults[projectId]`. Submitting selects the new session.

- [ ] **Step 1: Failing tests** (Testing Library, `post`/`get` mocked): Quit with a 409 asks and re-posts with `confirm: true`; sessions grouped and ordered; each `SessionState` gets its label; selecting posts `/viewed` and fetches events once; model list falls back to the four aliases when the cache is empty; effort select hidden for a model without levels; `bypassPermissions` never offered; defaults prefill; add-project error text shown.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): stream list, projects and new-session form`.

---

### Task 17: Conversation view

**Files:** Create `web/src/timeline.ts`, `web/src/components/Conversation.tsx`, `ActionRow.tsx`, `Markdown.tsx`, `NoticeBanner.tsx`, tests `web/src/timeline.test.ts`, `Conversation.test.tsx`.

**Interfaces:**
- Consumes: store events.
- Produces: `buildTimeline(events: EventEnvelope[]): TimelineItem[]` where `TimelineItem = { kind: 'user'; id; text; queue } | { kind: 'text'; id; text } | { kind: 'thinking'; id; text } | { kind: 'action'; id; name; input; result?: { ok; content; truncated? }; children: TimelineItem[]; task?: { status; description?; summary? } } | { kind: 'notice'; level; text } | { kind: 'decision'; decisionId } | { kind: 'turn'; ok; error? }`. Task 18 reads `queue` from `user` items; Task 19 renders `decision` items with `DecisionCard`.

Rules: items with `parentToolUseId` go into the `children` of the `action` with that id (at any depth); `tool.result` attaches to its `action`; `task` events with a `toolUseId` attach to that action's `task`; `user.queue` updates the matching `user` item; `decision.open` adds a `decision` item; `session.info`, `state`, `background` produce no items. Unknown parents: the item stays at top level.

Rendering: user messages; `text` as Markdown (react-markdown + remark-gfm + rehype-highlight; links open in a new tab; no raw HTML); `thinking` collapsed; `action` rows show `Name(summary)` where summary is the command for shell tools, the file path for Read/Edit/Write, the description for Agent, else the first string field; click to expand input/result; error results marked; children indented under the row. Notices as banners. Header: session title, model, and "N background tasks" from the latest `background` event. The list is virtualised with @tanstack/react-virtual and sticks to the bottom while the user is at the bottom.

- [ ] **Step 1: Failing tests**: `buildTimeline` nests a subagent's tool call under its `Agent` action, attaches results and task status, updates queue state, keeps orphans at top level; Conversation renders a Bash row as `Bash(git status)` and expands it on click; a notice renders as a banner; markdown code block gets highlighting classes; raw `<script>` in assistant text is not rendered as HTML.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): conversation view with nested action rows`.

---

### Task 18: Composer and steering

**Files:** Create `web/src/components/Composer.tsx`, test beside it.

**Interfaces:**
- Consumes: store (`selectedSessionId`, the session's state), `post`, `buildTimeline` user items with `queue`.

Behaviour: a `<textarea>` that grows to a max height; Enter sends, Shift+Enter inserts a newline, Enter during IME composition (`event.nativeEvent.isComposing`) does nothing; normal copy and paste. Send → `POST /send { text, mode: 'next' }` and clear. A "⋯" menu next to Send offers "Interrupt and send" (`mode: 'now'`) and "Send after this turn" (`mode: 'later'`). While the session is `working` or `needs_you`, a Stop button posts `/interrupt`. Messages whose `queue` is `queued` show as chips above the box with an × that posts `/cancel-message`. While the session is `asleep`, the placeholder reads "Send a message to wake this session"; after sending, the row shows "waking up…" until the state changes.

- [ ] **Step 1: Failing tests**: Enter posts `mode: 'next'`; Shift+Enter adds a newline and doesn't post; IME composing Enter doesn't post; "Interrupt and send" posts `mode: 'now'`; Stop visible only while working/needs you and posts `/interrupt`; a queued chip's × posts `/cancel-message` with its id; empty or whitespace-only text never posts.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): composer with queueing, stop and interrupt-and-send`.

---

### Task 19: Decision cards, inbox and attention signals

**Files:** Create `web/src/components/DecisionCard.tsx`, `QuestionForm.tsx`, `Inbox.tsx`, `web/src/attention.ts`, tests beside them.

**Interfaces:**
- Consumes: store `decisions`, `sessions`, `projects`, `settings.notifications.desktop`; `post('/api/decisions/:id/answer', DecisionAnswer)`.
- Produces: `DecisionCard({ decision, compact? })` used by the inbox and by `decision` timeline items; `titleFor(openCount: number): string` (`0` → `Sennit`, else `(n) Sennit`).

Card per kind (spec: inbox table): header with project · session (a link that selects the session) and age; body by kind:
- `permission`: tool + input summary (same summarizer as action rows) + `reason`; buttons Allow once, "Always allow (<suggestionLabel>)" when `suggestions` present, Deny with an optional note field.
- `gate`: as permission, plus "Your gate: <tool> <pattern>"; no "always allow" button.
- `question`: `QuestionForm` renders every question in `input.questions`: radio for single choice, checkboxes for `multiSelect`, plus "Other" with a text field; submit sends `{ kind: 'answers', answers }` with labels (multi-select joined by `", "`; Other sends the typed text).
- `plan`: `input.plan` rendered as Markdown; Approve (`allow`) and Reject with feedback (`deny` with the feedback as message).
- `other`: the tool name, raw input as JSON, and Decline (`deny`).
- On 409 the card shows "Already answered elsewhere" briefly; it is removed when `decision.closed` arrives.

Inbox: all open decisions oldest first; empty state "Nothing needs you." Attention: `document.title = titleFor(n)` on every change; when `settings.notifications.desktop` is on and the document is hidden, a new decision raises a browser `Notification` ("<session>: <tool> needs you"); the settings toggle requests permission.

- [ ] **Step 1: Failing tests**: each kind renders its controls; Allow posts `{ kind: 'allow' }`; Always allow posts `{ kind: 'allow', alwaysAllow: true }` and its label includes the suggestion label; Deny posts the note; a multi-select question posts `"Red, Blue"`; Other posts typed text; plan Reject posts `deny` with the feedback; 409 shows "Already answered elsewhere"; `titleFor(0) === 'Sennit'`, `titleFor(3) === '(3) Sennit'`; no Notification while the document is visible.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): decision cards, inbox and attention signals`.

---

### Task 20: Settings page

**Files:** Create `web/src/components/SettingsPage.tsx`, `GateRulesEditor.tsx`, tests beside them.

**Interfaces:**
- Consumes: store `settings`, `projects`; `post('/api/settings', Settings)`.

Sections: **Tool gates**: the personal list and a per-project list (project picker); each rule row has tool (free text with suggestions `shell`, `Bash`, `PowerShell`, `WebFetch`, `Edit`, `Write`), pattern (enabled only for shell tools), action (allow / ask / block); add, edit, remove; a project rule that overrides a personal one is marked "overrides your personal rule". A fixed note: "Gates see the commands Claude runs directly. A script file Claude writes and then runs is opaque to gates; use Claude Code's sandbox and deny rules for that." **Notifications**: desktop toggle. **Sessions**: "Sleep idle sessions after N minutes". **Claude Code**: path field (empty = find on PATH), with the health line. Save posts the whole settings object; validation errors from the server show inline. The page opens from the gear button in the stream list header (Task 16) and has a "Back" button.

- [ ] **Step 1: Failing tests**: renders the four starter rules; pattern disabled for `WebFetch`; adding a project rule `git push: allow` shows the override mark; saving posts the edited settings; a 400 shows its message; the script-file note is present.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): settings page with gate rules editor`.

---

### Task 21: End-to-end test, manual checklist, README

**Files:** Create `test/e2e.test.ts`, `docs/manual-checks.md`, `README.md`.

- [ ] **Step 1: Failing e2e test**: build is not required; start `main()`-equivalent wiring in-process (HTTP server on port 0, temp `SENNIT_HOME`, `settings.claudePath` unused, `claudeCommand` returning `fakeLaunch('e2e.json')`), then over HTTP: add a project, create a session with a prompt, receive via SSE a gate-ask decision for `git push` (starter rule), answer it, see `turn.done`, quit with `confirm`, restart the wiring on the same home, and see the session `asleep` with its full history from `GET /api/sessions/:id/events`.
- [ ] **Step 2:** FAIL. **Step 3:** wire whatever is missing (no new behaviour). **Step 4:** PASS on all three OSes in CI.
- [ ] **Step 5: `docs/manual-checks.md`**: a checklist to run against the real Claude before each release, one line per FINDINGS behaviour Sennit relies on: question card (#1), subagent nesting (#2), permission deny (#3), gate on an allowed call (#4), auto mode gate (#5, #17), interrupt (#6), background task finishing on its own (#7), `next`/`now`/`later` (#8–#10), queued chips (#11), resume after restart (#12), model list (#13), status dot (#14), notices (#15), version and account (#16), gate fail-closed by killing Sennit mid-gate (#19), a card left open 10 minutes (#20). Also one open question from the spec: run a skill whose body runs a shell command (`!` syntax) that a gate rule covers, and record whether `PreToolUse` sees it; if it doesn't, file it as the first part 1 follow-up (register `PreSkillShellCommand` with the same gate). Each line: what to do, what you should see. Plus: macOS, Linux and Windows each, with Bash and (on Windows) PowerShell gate checks.
- [ ] **Step 6: README.md**: what Sennit is (two sentences), requirements (Node ≥ 22.18, Claude Code ≥ 2.1.337, logged in), run from a clone (`npm install`, `npm run build`, `npm link`, `sennit`), dev mode (`npm run dev:server` + `npm run dev:web` with `--dev-origin http://localhost:5173`), where data lives (`~/.sennit`, `SENNIT_HOME`), gates in one paragraph including the script-file limit.
- [ ] **Step 7: Commit** `test: end-to-end flow; docs: manual checks and README`.
