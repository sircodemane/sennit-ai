# Part 2 plan 1: plumbing for workflow sessions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Claude connection and the gate engine everything workflow sessions need — a `files` tool group, Windows Job Object cleanup, Sennit-hosted tools over the control channel, role briefs and pre-allowed tools at launch, and built-in workflow gates — without changing how plain chat sessions behave.

**Architecture:** All changes sit in `server/claude/` (connection, a new job-object module), `server/gates/` (engine, a new built-in rules module) and `shared/tools.ts`. The connection learns one new control request (`mcp_message`) and three launch options; nothing in the session manager or UI changes except the Settings tool suggestions and the server's start-up call. Plan 2 (workflow engine) consumes these interfaces; plan 3 is the UI.

**Tech Stack:** TypeScript on Node 26 (run directly, `.ts` imports), vitest, the scriptable fake Claude in `test/fake-claude/`, `koffi` (new dependency, prebuilt binaries, Windows only at run time).

**Spec:** `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md` (sections "Spikes before building", "Gates" → "Tool group gates", "Windows process cleanup", "The task runner" → "No skills" / "Read-only roles"). Wire facts: `spikes/sdk-mcp/FINDINGS.md`, `spikes/job-object/FINDINGS.md`, `spikes/role-brief/FINDINGS.md`.

## Global Constraints

- No package that needs a compiler. `koffi` is allowed (prebuilt; npm 11 skips its install script and it still loads — spike 2).
- Cross-platform: Job Objects are Windows only; on macOS and Linux nothing new is loaded and the existing process-group `killTree` stays.
- Gates never loosen the person's own settings: an allow is still an empty hook reply, never `permissionDecision: "allow"`.
- Sennit's own tools are named `mcp__sennit__<tool>`; the server name is exactly `sennit`.
- Plain chat sessions launch exactly as today when none of the new launch options are set (no `sdkMcpServers`, no new flags).
- Single-file vitest runs must be started from `D:/projects/sennit` (upper-case `D:`).
- Never run `npm run build` (it writes the live `dist/`).

## Review Focus

1. **koffi fails to load on Windows** (missing optional package, antivirus): sessions must still start, stop falls back to `killTree`, one warning is logged. Test in Task 2.
2. **Assigning a job to a child that already exited** (Claude died in start-up): no throw, the connection still reports the exit normally. Test in Task 2.
3. **A tool host that throws or a `tools/call` for an unknown tool**: Claude gets an `isError` result with the message; the session carries on. Test in Task 3.
4. **An `mcp_message` for a server other than `sennit`, or before any tools were registered**: a control `error` response, never a hang. Test in Task 3.
5. **A person's project rule with the same key as a built-in rule** (e.g. a project rule `Skill: allow`): the built-in block still wins. Test in Task 4.

---

### Task 1: The `files` tool group

**Files:**
- Modify: `shared/tools.ts` (add the group next to `SHELL_TOOLS`; teach `isKnownRuleTool`)
- Modify: `server/gates/engine.ts:57-62` (`toolMatches`)
- Modify: `web/src/components/SettingsPage.tsx:13` (`TOOL_SUGGESTIONS`) and the rule editor's hint for a suggestion (`web/src/components/GateRulesEditor.tsx`)
- Test: `server/gates/engine.test.ts`, `shared/tools.test.ts` (create if absent), `web/src/components/GateRulesEditor.test.tsx` (if the editor has tests; else SettingsPage's)

**Interfaces:**
- Produces: `export const FILE_TOOLS: readonly string[] = ['Write', 'Edit', 'NotebookEdit', 'MultiEdit']`, `export function isFileTool(toolName: string): boolean` in `shared/tools.ts`. Rule tool name `files` (compares case-insensitively like `shell`).

- [ ] **Step 1: Write the failing tests**

```ts
// engine.test.ts
describe('files group', () => {
  const ask: GateRule = { id: 'f', tool: 'files', action: 'ask' }
  it.each(['Write', 'Edit', 'NotebookEdit', 'MultiEdit', 'edit'])('matches %s', (tool) => {
    expect(evaluateGate({ toolName: tool, toolInput: {}, toolUseId: 't' }, [ask]).action).toBe('ask')
  })
  it('does not match Read or Bash', () => {
    expect(evaluateGate({ toolName: 'Read', toolInput: {}, toolUseId: 't' }, [ask]).action).toBe('allow')
    expect(evaluateGate({ toolName: 'Bash', toolInput: { command: 'echo > x' }, toolUseId: 't' }, [ask]).action).toBe('allow')
  })
  it('strictest wins against a single-tool rule', () => {
    const rules: GateRule[] = [ask, { id: 'w', tool: 'Write', action: 'block' }]
    expect(evaluateGate({ toolName: 'Write', toolInput: {}, toolUseId: 't' }, rules).action).toBe('block')
    expect(evaluateGate({ toolName: 'Edit', toolInput: {}, toolUseId: 't' }, rules).action).toBe('ask')
  })
})
// tools.test.ts
it('knows the files group', () => {
  expect(isKnownRuleTool('files')).toBe(true)
  expect(isShellRuleTool('files')).toBe(false)
  expect(ruleKey({ tool: 'Files', pattern: 'x' })).toBe(ruleKey({ tool: 'files' }))
})
```

- [ ] **Step 2: Run to verify they fail** — `cd D:/projects/sennit && npx vitest run server/gates/engine.test.ts shared/tools.test.ts` → FAIL (`files` matches nothing; `isKnownRuleTool('files')` false).

- [ ] **Step 3: Implement.** Add `FILE_TOOLS` / `isFileTool` (compare with `toolKey`); add `'files'` to `KNOWN`; in `toolMatches`, `if (rule === 'files') return isFileTool(toolName)`. Add `'files'` first in `TOOL_SUGGESTIONS`; the editor shows, for a `files` rule, the hint: `Covers Write, Edit, NotebookEdit and MultiEdit. Shell commands can still write files; add shell rules for those.`

- [ ] **Step 4: Run the tests** (same command plus the web test file) → PASS. Run `npm run typecheck` → no errors.

- [ ] **Step 5: Commit** — `git commit -m "feat: files tool group for gate rules"`; close `docs/tickets/2026-12-07-tool-group-gates.md` (status `done`, note the group name and combine rule) in the same commit.

---

### Task 2: Windows Job Objects

**Files:**
- Create: `server/claude/job-object.ts`
- Modify: `server/claude/connection.ts` (constructor after `spawn`, `stop()`, `finish()`)
- Modify: `server/cli.ts` (`main`, before anything is spawned)
- Modify: `package.json` (dependency `koffi`)
- Modify: `test/fake-claude/fake-claude.mjs` (new step `grandchild`)
- Test: `server/claude/job-object.test.ts`, `server/claude/connection.test.ts`

**Interfaces:**
- Produces (in `job-object.ts`):
  - `export type KillOnCloseJob = { assign(pid: number): boolean; close(): void }`
  - `export function createKillOnCloseJob(): KillOnCloseJob | null` — `null` on non-Windows or when koffi/kernel32 can't load (logs one `console.warn` the first time, naming the reason).
  - ~~`export function putSelfInKillOnCloseJob(): boolean`~~ (dropped during review: it captured the browser; see spec)
- Fake Claude step: `{ grandchild: { ms: number } }` spawns `process.execPath -e "setTimeout(()=>{}, ms)"` with `detached: process.platform === 'win32', stdio: 'ignore'`, `unref()`s it, and records `{ grandchildPid }` in the transcript.

- [ ] **Step 1: Write the failing tests**

```ts
// job-object.test.ts
describe.runIf(process.platform === 'win32')('kill-on-close job', () => {
  it('kills a detached grandchild whose parent already exited when the job closes', async () => {
    // parent: node script that spawns a detached grandchild (setTimeout 300 s), prints its pid, then exits
    const job = createKillOnCloseJob()!
    const parent = spawn(process.execPath, ['-e', GRANDCHILD_SCRIPT], { stdio: ['ignore', 'pipe', 'ignore'] })
    expect(job.assign(parent.pid!)).toBe(true)
    const gpid = Number(await firstLine(parent.stdout))
    await once(parent, 'exit')
    expect(isAlive(gpid)).toBe(true)
    job.close()
    await waitFor(() => !isAlive(gpid), 'grandchild gone', 5000)
  })
  it('assign returns false (no throw) for a process that already exited', async () => {
    const child = spawn(process.execPath, ['-e', ''])
    await once(child, 'exit')
    expect(createKillOnCloseJob()!.assign(child.pid!)).toBe(false)
  })
})
describe.runIf(process.platform !== 'win32')('elsewhere', () => {
  it('creates no job', () => expect(createKillOnCloseJob()).toBeNull())
})

// connection.test.ts — the ticket's test-first case, all platforms
it('stop() leaves nothing behind when Claude exits promptly but left a grandchild', async () => {
  const { conn, transcript } = await start(scenario([{ grandchild: { ms: 300_000 } }]))
  const gpid = await waitFor(async () => (await transcript()).find((f) => f.grandchildPid)?.grandchildPid)
  await conn.stop(500)
  await waitFor(() => !isAlive(gpid), 'grandchild gone', 5000)
})
```

`isAlive(pid)` = `try { process.kill(pid, 0); return true } catch { return false }`. On macOS/Linux the fake's grandchild is in Claude's process group, so the connection test also passes there only if `stop()` kills the group even when Claude exited on its own — see Step 3.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/claude/job-object.test.ts server/claude/connection.test.ts -t "grandchild|job"` → FAIL (module missing; grandchild survives).

- [ ] **Step 3: Implement.**
  - `npm install koffi` (commit the lock file).
  - `job-object.ts`: lift the bindings and struct layout from `spikes/job-object/FINDINGS.md` ("kernel32 calls") — `CreateJobObjectW`, `SetInformationJobObject` with `JobObjectExtendedLimitInformation` (9) and `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (0x2000) only, `OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE)`, `AssignProcessToJobObject`, `CloseHandle`. Load koffi with a dynamic `import()` inside a try, only when `process.platform === 'win32'`. Check every return value; `close()` is idempotent.
  - `connection.ts`: right after `spawn`, `this.job = createKillOnCloseJob(); this.job?.assign(this.pid)`. In `finish()` (Claude has exited, for any reason) call `this.job?.close()`. In `stop()`, on Windows with a job, skip `killTree` and close the job after the grace period instead; without a job, keep `killTree`. On macOS/Linux, also call `killTree(this.pid)` in `finish()` (the group outlives its leader; `process.kill(-pid)` still reaches it) — this is the ticket's case A.
  - ~~`cli.ts` `main`: call `putSelfInKillOnCloseJob()` before the server starts any session.~~ (dropped during review: it captured the browser; see spec)

- [ ] **Step 4: Run the tests** → PASS on this machine (Windows). Run the full suite `npm test` → all pass.

- [ ] **Step 5: Commit** — `git commit -m "fix: kill a session's whole process tree with a Windows job object"`; close `docs/tickets/2026-12-07-child-process-outlives-sennit-windows.md` (status `done`, root cause from the spike) in the same commit.

---

### Task 3: Sennit-hosted tools on the connection

**Files:**
- Modify: `server/claude/connection.ts` (`Deps`, `start()`'s initialize frame, `onControlRequest`, new private `onMcpMessage`)
- Modify: `test/fake-claude/fake-claude.mjs` (new step `mcp`)
- Test: `server/claude/connection.test.ts`

**Interfaces:**
- Produces (exported from `connection.ts`):
  ```ts
  export type SennitTool = { name: string; description: string; inputSchema: Record<string, unknown> }
  export type ToolResult = { ok: true; text: string } | { ok: false; error: string }
  export type ToolHost = {
    tools(): SennitTool[]
    call(name: string, args: unknown, ctx: { toolUseId: string | undefined }): Promise<ToolResult>
  }
  // Deps gains: tools?: ToolHost
  ```
- Wire (from `spikes/sdk-mcp/FINDINGS.md`): with `deps.tools`, `initialize` carries `sdkMcpServers: ['sennit']`. Answer each `control_request` `mcp_message` (`server_name`, `message` JSON-RPC) with `{ subtype:'success', request_id, response: { mcp_response: <JSON-RPC reply> } }`:
  - `initialize` → `{ protocolVersion: <echo params.protocolVersion>, capabilities: { tools: {} }, serverInfo: { name: 'sennit', version: <package version> } }`
  - a notification (no `id`) → `{ jsonrpc:'2.0', result:{}, id:0 }`
  - `tools/list` → `{ tools: host.tools() }`
  - `tools/call` → `{ content:[{ type:'text', text }] }` or `{ isError:true, content:[{ type:'text', text:error }] }`; `ctx.toolUseId` from `params._meta["claudecode/toolUseId"]`
  - unknown method → JSON-RPC `error: { code: -32601, message }`
  - `server_name !== 'sennit'`, or no `deps.tools` → control `error` response (as for an unknown subtype, but no notice).
- Fake Claude step: `{ mcp: { method, params?, notification?: true }, server?: string, as? }` sends `mcp_message` with an auto JSON-RPC id (none when `notification`); waits for the reply unless `as`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('sennit tools', () => {
  const host = (call = vi.fn(async () => ({ ok: true, text: 'saved' }) as ToolResult)): ToolHost => ({
    tools: () => [{ name: 'save_note', description: 'Save a note', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
    call,
  })
  it('registers the server only when tools are given', async () => {
    const a = await start(scenario([]), {}); const b = await start(scenario([]), { tools: host() })
    expect(initFrame(await a.transcript()).request.sdkMcpServers).toBeUndefined()
    expect(initFrame(await b.transcript()).request.sdkMcpServers).toEqual(['sennit'])
  })
  it('answers the handshake, tools/list and tools/call', async () => {
    const call = vi.fn(async () => ({ ok: true, text: 'saved' }) as ToolResult)
    const s = await start(scenario([
      { mcp: { method: 'initialize', params: { protocolVersion: '2025-11-25' } } },
      { mcp: { method: 'notifications/initialized', notification: true } },
      { mcp: { method: 'tools/list' } },
      { mcp: { method: 'tools/call', params: { name: 'save_note', arguments: { text: 'hi' }, _meta: { 'claudecode/toolUseId': 'toolu_1' } } } },
    ]), { tools: host(call) })
    expect((await s.replyTo(1)).response.mcp_response.result.protocolVersion).toBe('2025-11-25')
    expect((await s.replyTo(3)).response.mcp_response.result.tools[0].name).toBe('save_note')
    expect((await s.replyTo(4)).response.mcp_response.result).toEqual({ content: [{ type: 'text', text: 'saved' }] })
    expect(call).toHaveBeenCalledWith('save_note', { text: 'hi' }, { toolUseId: 'toolu_1' })
  })
  it('turns a failed or throwing call into isError', async () => { /* host returns {ok:false,error:'no tasks'} → isError:true, text 'no tasks'; host throws → isError:true, text contains the message */ })
  it('refuses another server name with a control error', async () => { /* step server:'other' → replyTo(1).subtype === 'error' */ })
})
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/claude/connection.test.ts -t "sennit tools"` → FAIL.

- [ ] **Step 3: Implement** `onMcpMessage(requestId, req)` in `connection.ts` and route `case 'mcp_message'` to it in `onControlRequest`. Sanitize tool result text with `sanitizeText` before sending. A throwing `call` becomes `{ ok:false, error: \`Sennit tool error: ${message}\` }`. Read the package version once (as `health.ts` or `cli.ts` already does, if so; else `'0'`).

- [ ] **Step 4: Run the tests** → PASS; `npm test` → all pass.

- [ ] **Step 5: Commit** — `git commit -m "feat: host Sennit's own tools over the control channel"`

---

### Task 4: Launch options and built-in workflow gates

**Files:**
- Modify: `server/claude/connection.ts` (`ClaudeLaunch`, `claudeArgs`, the block message in `hookReply`)
- Modify: `shared/types.ts` (`GateRule` gains optional `reason`)
- Create: `server/gates/builtin.ts`
- Test: `server/claude/connection.test.ts` (`claudeArgs` cases, block reason), `server/gates/builtin.test.ts`

**Interfaces:**
- Produces:
  - `ClaudeLaunch` gains `briefFile?: string` → `--append-system-prompt-file <path>`; `allowedTools?: string[]` → `--allowedTools <comma-joined>` (only when non-empty).
  - `GateRule` gains `reason?: string`. When a **block** verdict's rule has `reason`, the deny text is exactly that reason (instead of `Blocked by your Sennit gate "<label>". …`).
  - `server/gates/builtin.ts`:
    ```ts
    export type WorkflowRole = 'requirements' | 'planning' | 'implementer' | 'reviewer'
    export const READ_ONLY_ROLES: ReadonlySet<WorkflowRole>  // requirements, planning, reviewer
    export function builtinRules(role: WorkflowRole | undefined): GateRule[]
    export function rulesFor(personal: GateRule[], project: GateRule[], role: WorkflowRole | undefined): GateRule[]
    ```
    `builtinRules(undefined)` is `[]`. Any role gets `{ id: 'builtin:skill', tool: 'Skill', action: 'block', reason: 'Sennit workflow sessions do not use skills. Follow your Sennit brief and use the mcp__sennit__ tools it names.' }`. Read-only roles also get `{ id: 'builtin:files', tool: 'files', action: 'block', reason: 'This Sennit role does not change files. Report what should change instead.' }`. `rulesFor` = `[...effectiveRules(personal, project), ...builtinRules(role)]` (appended after the override step, so no person's rule can replace them; strictest wins does the rest).

- [ ] **Step 1: Write the failing tests**

```ts
// connection.test.ts
it('passes the brief and allowed tools only when set', () => {
  const base: ClaudeLaunch = { command: 'claude', cwd: '.', model: 'haiku', permissionMode: 'default' }
  expect(claudeArgs(base)).not.toContain('--append-system-prompt-file')
  expect(claudeArgs(base)).not.toContain('--allowedTools')
  const args = claudeArgs({ ...base, briefFile: '/b/planning.md', allowedTools: ['mcp__sennit__save_tasks', 'mcp__sennit__save_spec'] })
  expect(args).toEqual(expect.arrayContaining(['--append-system-prompt-file', '/b/planning.md', '--allowedTools', 'mcp__sennit__save_tasks,mcp__sennit__save_spec']))
})
it('a block rule with a reason sends that reason', async () => {
  const rule: GateRule = { id: 'builtin:skill', tool: 'Skill', action: 'block', reason: 'No skills here.' }
  const s = await start(scenario([{ hook: { tool_name: 'Skill', tool_input: { skill: 'superpowers:brainstorming' }, tool_use_id: 't1' } }]),
    { gate: () => ({ action: 'block', rule }) })
  expect((await s.replyTo(1)).response.hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: 'No skills here.' })
})
// builtin.test.ts
it('plain sessions get no built-in rules', () => expect(builtinRules(undefined)).toEqual([]))
it('every role blocks Skill; read-only roles also block files', () => {
  expect(evaluateGate(call('Skill'), rulesFor([], [], 'implementer')).action).toBe('block')
  expect(evaluateGate(call('Edit'), rulesFor([], [], 'implementer')).action).toBe('allow')
  for (const role of ['requirements', 'planning', 'reviewer'] as const) expect(evaluateGate(call('Write'), rulesFor([], [], role)).action).toBe('block')
})
it('a project rule cannot replace a built-in rule', () => {
  const project: GateRule[] = [{ id: 'p', tool: 'Skill', action: 'allow' }]
  expect(evaluateGate(call('Skill'), rulesFor([], project, 'planning')).action).toBe('block')
})
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run server/claude/connection.test.ts server/gates/builtin.test.ts` → FAIL.

- [ ] **Step 3: Implement** the two launch flags in `claudeArgs`, `reason` in `GateRule` and in `hookReply`'s block branch, and `builtin.ts`. The settings validator must reject a person's rule that carries `reason` or an id starting `builtin:` (built-ins are never stored).

- [ ] **Step 4: Run the tests** → PASS; `npm test` and `npm run typecheck` → clean.

- [ ] **Step 5: Commit** — `git commit -m "feat: role briefs, pre-allowed tools and built-in workflow gates"`

---

## After this plan

Plan 2 (workflow engine: store, tasks, worktrees, state machine, runner, tool host per role, prompts) and plan 3 (UI) are written next, against the interfaces above.
