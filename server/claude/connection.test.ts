import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { Decision, Draft, GateRule, GateVerdict, NormalizedEvent } from '../../shared/types.ts'
import { fakeLaunch, readTranscript } from '../../test/helpers.ts'
import { waitFor } from '../../test/wait.ts'
import { startClaude, childEnv, claudeArgs, createLineBuffer, StartupRefused } from './connection.ts'
import type { ClaudeConnection, ClaudeLaunch, GateFn, ToolHost, ToolResult } from './connection.ts'

const PUSH_RULE: GateRule = { id: 'r1', tool: 'Bash', pattern: 'git push', action: 'ask' }

const live: ClaudeConnection[] = []
const transcripts: string[] = []
afterEach(async () => {
  await Promise.all(live.splice(0).map((c) => c.stop(500)))
  await Promise.all(transcripts.splice(0).map((t) => fs.rm(t, { force: true })))
})

function launchFor(scenario: string, extra: Partial<ClaudeLaunch> = {}) {
  const fake = fakeLaunch(scenario)
  transcripts.push(fake.transcript)
  const launch: ClaudeLaunch = {
    command: fake.command, prefixArgs: fake.prefixArgs, cwd: process.cwd(), model: 'haiku', permissionMode: 'default',
    baseEnv: { ...process.env, ...fake.env }, ...extra,
  }
  return { fake, launch }
}

async function start(scenario: string, opts: { onTap?: (e: NormalizedEvent) => void; onDraft?: (d: Draft | null) => void; gate?: GateFn; launch?: Partial<ClaudeLaunch>; tools?: ToolHost } = {}) {
  const { fake, launch } = launchFor(scenario, opts.launch)
  const events: NormalizedEvent[] = []
  const raw: Array<{ dir: 'in' | 'out'; frame: unknown }> = []
  const conn = await startClaude(launch, {
    gate: opts.gate ?? (() => ({ action: 'allow' })),
    onEvent: (e) => { events.push(e); opts.onTap?.(e) },
    onRaw: (dir, frame) => raw.push({ dir, frame }),
    onDraft: opts.onDraft,
    sessionId: 'sess-1',
    tools: opts.tools,
  })
  live.push(conn)
  const transcript = () => readTranscript(fake.transcript)
  /** The host's reply (as the fake received it) to the fake's n-th control request. */
  const replyTo = (n: number) => waitFor(async () => (await transcript()).find(
    (f) => f.type === 'control_response' && f.response?.request_id === `fake-req-${n}`,
  )?.response, `reply to fake-req-${n}`)
  const replyToId = (id: string) => waitFor(async () => (await transcript()).find(
    (f) => f.type === 'control_response' && f.response?.request_id === id,
  )?.response, `reply to ${id}`)
  const opened = (n = 1) => waitFor(() => {
    const all = events.filter((e) => e.type === 'decision.open')
    return all.length >= n && (all[n - 1] as { decision: Decision }).decision
  }, `decision ${n}`)
  return { conn, events, raw, fake, transcript, replyTo, replyToId, opened }
}

const pidAlive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('partial messages', () => {
  async function runStream() {
    const log: Array<{ draft: string | null } | { event: NormalizedEvent }> = []
    const s = await start('stream.json', { onDraft: (d) => log.push({ draft: d && d.text }), onTap: (event) => log.push({ event }) })
    s.conn.send('m1', 'hi', 'next')
    await waitFor(() => s.events.some((e) => e.type === 'turn.done') && log.some((l) => 'draft' in l && l.draft === null) && s.raw.some((r) => (r.frame as any)?.event?.type === 'message_stop'), 'the stream')
    return { s, log }
  }

  it('reports the growing draft, then null after the finished text', async () => {
    const { log } = await runStream()
    const seq = log.filter((l) => 'draft' in l || l.event.type === 'assistant.text')
    expect(seq).toEqual([
      { draft: 'Hel' }, { draft: 'Hello ' }, { draft: 'Hello world' },
      { event: expect.objectContaining({ type: 'assistant.text', text: 'Hello world', messageId: 'msg_1' }) },
      { draft: null },
    ])
  })

  it('does not write text deltas to the raw log', async () => {
    const { s } = await runStream()
    const types = s.raw.map((r) => (r.frame as any)?.event?.type).filter(Boolean)
    expect(types).toContain('message_start')
    expect(types).toContain('content_block_start')
    expect(types).toContain('content_block_stop')
    expect(types).not.toContain('content_block_delta')
  })
})

describe('childEnv', () => {
  it('drops CLAUDECODE and CLAUDE_CODE_* and turns on session state events', () => {
    const env = childEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '0', CLAUDE_CONFIG_DIR: '/c' })
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' })
  })

  it('keeps the user settings on the pass-through list and still drops the session-internal variables', () => {
    const env = childEnv({
      PATH: '/bin',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'tok',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
      CLAUDE_CODE_SESSION_ID: 'parent',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/s',
      CLAUDE_CODE_SOMETHING_NEW: 'x',
    })
    expect(env).toEqual({
      PATH: '/bin',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'tok',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    })
  })

  it('keeps a pass-through setting whatever its case (Windows env names are case-insensitive)', () => {
    expect(childEnv({ claude_code_use_bedrock: '1' }).claude_code_use_bedrock).toBe('1')
  })
})

describe('createLineBuffer', () => {
  it('joins lines split across chunks and splits chunks holding several lines', () => {
    const lines: string[] = []
    const buf = createLineBuffer((l) => lines.push(l))
    buf.push('{"a":')
    buf.push('1}\n{"b":2}\r\n{"c"')
    expect(lines).toEqual(['{"a":1}', '{"b":2}'])
    buf.push(':3}')
    buf.end()
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}'])
  })
})

async function scenario(steps: unknown[], extra: Record<string, unknown> = {}): Promise<string> {
  const file = path.join(os.tmpdir(), `sennit-scenario-${randomUUID()}.json`)
  await fs.writeFile(file, JSON.stringify({
    initialize: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337', account: { email: 'test@example.invalid' }, models: [] },
    steps,
    ...extra,
  }))
  transcripts.push(file)
  return file
}

describe('startClaude', () => {
  it('initializes with a fail-closed gate hook and reports session.ready', async () => {
    const s = await start('hello.json')
    const t = await s.transcript()
    const gateHook = [{ hookCallbackIds: ['gate'], timeout: 30, onFailure: 'block' }]
    expect(t[1]).toMatchObject({
      type: 'control_request',
      request: { subtype: 'initialize', perTaskStopAffordance: true, hooks: { PreToolUse: gateHook, PreSkillShellCommand: gateHook } },
    })
    expect(s.events.find((e) => e.type === 'session.ready')).toEqual({
      type: 'session.ready', claudeSessionId: '', cliVersion: '2.1.337', account: { email: 'test@example.invalid' }, models: [],
    })
    expect(s.conn.info).toMatchObject({ cliVersion: '2.1.337', account: { email: 'test@example.invalid' }, models: [] })
    expect(s.conn.pid).toBe(t[0].pid)
    expect(s.raw[0]).toMatchObject({ dir: 'out', frame: { type: 'control_request' } })
    expect(s.raw.some((r) => r.dir === 'in')).toBe(true)
  })

  it('sends user messages and translates what comes back', async () => {
    const s = await start('hello.json')
    s.conn.send('m1', 'yo', 'next')
    await waitFor(() => s.events.some((e) => e.type === 'turn.done'), 'turn.done')
    const user = (await s.transcript()).find((f) => f.type === 'user')
    expect(user).toEqual({ type: 'user', message: { role: 'user', content: 'yo' }, parent_tool_use_id: null, session_id: '', uuid: 'm1', priority: 'next' })
    expect(s.events).toContainEqual({ type: 'user.queue', id: 'm1', queue: 'queued' })
    expect(s.events).toContainEqual(expect.objectContaining({ type: 'assistant.text', text: 'hi' }))
    expect(s.events).toContainEqual(expect.objectContaining({ type: 'session.info', claudeSessionId: 'fake-session-1', model: 'haiku' }))
    expect(s.conn.info.claudeSessionId).toBe('fake-session-1')
  })

  it('adds --settings for thinking summaries and --prompt-suggestions only when asked', () => {
    const base: ClaudeLaunch = { command: 'claude', cwd: '/a', model: 'haiku', permissionMode: 'default' }
    expect(claudeArgs(base)).not.toContain('--settings')
    expect(claudeArgs({ ...base, thinkingSummaries: true }).slice(-2)).toEqual(['--settings', '{"showThinkingSummaries":true}'])
    expect(claudeArgs(base)).not.toContain('--prompt-suggestions')
    expect(claudeArgs({ ...base, promptSuggestions: true })).toContain('--prompt-suggestions')
  })

  it('passes the brief and allowed tools only when set', () => {
    const base: ClaudeLaunch = { command: 'claude', cwd: '.', model: 'haiku', permissionMode: 'default' }
    expect(claudeArgs(base)).not.toContain('--append-system-prompt-file')
    expect(claudeArgs(base)).not.toContain('--allowedTools')
    expect(claudeArgs({ ...base, allowedTools: [] })).not.toContain('--allowedTools')
    const args = claudeArgs({ ...base, briefFile: '/b/planning.md', allowedTools: ['mcp__sennit__save_tasks', 'mcp__sennit__save_spec'] })
    expect(args).toEqual(expect.arrayContaining(['--append-system-prompt-file', '/b/planning.md', '--allowedTools', 'mcp__sennit__save_tasks,mcp__sennit__save_spec']))
  })

  it('passes one --add-dir per directory, before --allowedTools', () => {
    const base: ClaudeLaunch = { command: 'claude', cwd: '.', model: 'haiku', permissionMode: 'default' }
    expect(claudeArgs(base)).not.toContain('--add-dir')
    const args = claudeArgs({ ...base, addDirs: ['/a', '/b'], allowedTools: ['t'] })
    const at = args.indexOf('--add-dir')
    expect(args.slice(at, at + 4)).toEqual(['--add-dir', '/a', '--add-dir', '/b'])
    expect(args.indexOf('--allowedTools')).toBeGreaterThan(at + 3)
  })

  it('a block rule with a reason sends that reason', async () => {
    const rule: GateRule = { id: 'builtin:skill', tool: 'Skill', action: 'block', reason: 'No skills here.' }
    const s = await start(await scenario([{ hook: { tool_name: 'Skill', tool_input: { skill: 'superpowers:brainstorming' }, tool_use_id: 't1' } }]),
      { gate: () => ({ action: 'block', rule }) })
    expect((await s.replyTo(1)).response.hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: 'No skills here.' })
  })

  it('passes --resume and --effort and the session environment', async () => {
    const prev = process.env.CLAUDECODE
    process.env.CLAUDECODE = '1'
    try {
      const s = await start('hello.json', { launch: { resumeId: 'fake-session-9', effort: 'high', permissionMode: 'plan' } })
      const [head] = await s.transcript()
      expect(head.argv).toEqual([
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
        '--permission-prompt-tool', 'stdio', '--permission-mode', 'plan', '--model', 'haiku',
        '--effort', 'high', '--resume', 'fake-session-9',
      ])
      expect(head.env).toEqual({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1', CLAUDECODE: null })
      expect(s.conn.info.claudeSessionId).toBe('fake-session-9')
    } finally {
      if (prev === undefined) delete process.env.CLAUDECODE
      else process.env.CLAUDECODE = prev
    }
  })

  it('gate ask: hook replies ask, the next prompt for that call is a gate card, allow returns the input', async () => {
    const calls: unknown[] = []
    const s = await start('gate.json', { gate: (call) => { calls.push(call); return { action: 'ask', rule: PUSH_RULE } } })
    expect(await s.replyTo(1)).toEqual({
      subtype: 'success', request_id: 'fake-req-1',
      response: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sennit gate: Bash git push' } },
    })
    expect(calls).toEqual([{ toolName: 'Bash', toolInput: { command: 'git push' }, toolUseId: 'tu1', agentId: undefined }])
    const d = await s.opened()
    expect(d).toMatchObject({ kind: 'gate', gateRule: PUSH_RULE, sessionId: 'sess-1', toolName: 'Bash', input: { command: 'git push' }, reason: 'Sennit gate: Bash git push' })
    s.conn.answer(d.id, { kind: 'allow' })
    expect((await s.replyTo(2)).response).toEqual({ behavior: 'allow', updatedInput: { command: 'git push' } })
    expect(s.events).toContainEqual({ type: 'decision.closed', id: d.id, how: 'answered', outcome: { kind: 'allow' } })
    expect(() => s.conn.answer(d.id, { kind: 'allow' })).toThrow('decision not open')
  })

  it('gate allow: hook reply is exactly {} and the later prompt is an ordinary permission', async () => {
    const s = await start('gate.json', { gate: () => ({ action: 'allow' }) })
    const reply = await s.replyTo(1)
    expect(reply.response).toEqual({})
    expect(JSON.stringify(reply)).not.toContain('permissionDecision')
    expect((await s.opened()).kind).toBe('permission')
  })

  it('gate block: hook denies and names the rule', async () => {
    const s = await start('gate.json', { gate: () => ({ action: 'block', rule: { ...PUSH_RULE, action: 'block' }, unclear: true }) })
    expect((await s.replyTo(1)).response).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse', permissionDecision: 'deny',
        permissionDecisionReason: 'Blocked by your Sennit gate "Bash git push". Do not retry; ask the user. Sennit could not read this command with confidence.',
      },
    })
  })

  it('gate ask without a pattern names the tool; unclear adds the sentence', async () => {
    const s = await start('gate.json', { gate: () => ({ action: 'ask', rule: { id: 'r2', tool: 'Bash', action: 'ask' }, unclear: true }) })
    expect((await s.replyTo(1)).response.hookSpecificOutput.permissionDecisionReason)
      .toBe('Sennit gate: Bash. Sennit could not read this command with confidence.')
  })

  it('an unclear ask with candidates: the reason lists them and the gate card says it is unclear', async () => {
    const reset: GateRule = { id: 'r3', tool: 'shell', pattern: 'git reset --hard', action: 'ask' }
    const s = await start('gate.json', { gate: () => ({ action: 'ask', unclear: true, candidates: [PUSH_RULE, reset] }) })
    expect((await s.replyTo(1)).response.hookSpecificOutput.permissionDecisionReason)
      .toBe('Sennit gate: Bash. Sennit could not read this command with confidence. It may run something these gates ask about: git push, git reset --hard.')
    const d = await s.opened()
    expect(d).toMatchObject({ kind: 'gate', gateUnclear: true, gateCandidates: [PUSH_RULE, reset] })
    expect(d.gateRule).toBeUndefined()
  })

  it('an unclear ask without candidates is still a gate card, marked unclear', async () => {
    const s = await start('gate.json', { gate: () => ({ action: 'ask', unclear: true }) })
    expect((await s.replyTo(1)).response.hookSpecificOutput.permissionDecisionReason)
      .toBe('Sennit gate: Bash. Sennit could not read this command with confidence.')
    const d = await s.opened()
    expect(d).toMatchObject({ kind: 'gate', gateUnclear: true })
    expect(d.gateCandidates).toBeUndefined()
  })

  it('a throwing gate asks instead and warns', async () => {
    const s = await start('gate.json', { gate: () => { throw new Error('rules corrupt') } })
    expect((await s.replyTo(1)).response.hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sennit gate error: rules corrupt',
    })
    expect(s.events).toContainEqual({ type: 'notice', level: 'warning', text: 'Sennit gate error: rules corrupt' })
    expect((await s.opened()).kind).toBe('gate')
  })

  describe('skill shell commands (PreSkillShellCommand, R16)', () => {
    const CANT = "needs approval; skill commands can't be approved interactively."
    const NEEDS = `${CANT} To run it, set that rule to allow, either in your gates or with a project rule of the same tool and pattern. A narrower allow rule won't override it.`
    const notices = (s: { events: NormalizedEvent[] }) => s.events.filter((e) => e.type === 'notice')

    it('ask becomes deny, echoes the event name, and leaves a notice; no card opens', async () => {
      const calls: unknown[] = []
      const s = await start('skill-shell.json', { gate: (call) => { calls.push(call); return { action: 'ask', rule: PUSH_RULE } } })
      const reason = `Sennit gate: 'Bash git push' ${NEEDS}`
      expect((await s.replyTo(1)).response).toEqual({
        hookSpecificOutput: { hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason },
      })
      expect(calls).toEqual([{ toolName: 'Bash', toolInput: { command: 'git push' }, toolUseId: 'sk1', agentId: undefined }])
      await waitFor(() => notices(s).length > 0, 'notice')
      expect(notices(s)).toEqual([{ type: 'notice', level: 'warning', text: `Sennit denied a command from the skill "deploy" (git push): ${reason}` }])
      expect(s.events.some((e) => e.type === 'decision.open')).toBe(false)
    })

    it('an unclear ask uses the unclear variant', async () => {
      const s = await start('skill-shell.json', { gate: () => ({ action: 'ask', rule: PUSH_RULE, unclear: true }) })
      expect((await s.replyTo(1)).response.hookSpecificOutput.permissionDecisionReason)
        .toBe(`Sennit gate: 'Bash git push' ${NEEDS} Sennit could not read this command with confidence.`)
    })

    it('a throwing gate denies too, with both notices', async () => {
      const s = await start('skill-shell.json', { gate: () => { throw new Error('rules corrupt') } })
      const reply = (await s.replyTo(1)).response.hookSpecificOutput
      expect(reply).toMatchObject({ hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny' })
      expect(reply.permissionDecisionReason).toBe(`Sennit gate: 'Bash' ${CANT} Sennit could not read this command with confidence.`)
      await waitFor(() => notices(s).length >= 2, 'notices')
      expect(notices(s)[0]).toEqual({ type: 'notice', level: 'warning', text: 'Sennit gate error: rules corrupt' })
    })

    it('block stays a deny, with a notice', async () => {
      const s = await start('skill-shell.json', { gate: () => ({ action: 'block', rule: { ...PUSH_RULE, action: 'block' } }) })
      const reason = 'Blocked by your Sennit gate "Bash git push". Do not retry; ask the user.'
      expect((await s.replyTo(1)).response).toEqual({
        hookSpecificOutput: { hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason },
      })
      await waitFor(() => notices(s).length > 0, 'notice')
      expect(notices(s)).toEqual([{ type: 'notice', level: 'warning', text: `Sennit denied a command from the skill "deploy" (git push): ${reason}` }])
    })

    it('allow passes through with an empty reply and no notice', async () => {
      const s = await start('skill-shell.json', { gate: () => ({ action: 'allow' }) })
      expect((await s.replyTo(1)).response).toEqual({})
      expect(notices(s)).toEqual([])
    })

    it('a skill command without a tool name is checked as both Bash and PowerShell; the stricter verdict wins', async () => {
      const seen: string[] = []
      const s = await start('skill-shell-noname.json', {
        gate: (call) => { seen.push(call.toolName); return call.toolName === 'PowerShell' ? { action: 'block', rule: PUSH_RULE } : { action: 'allow' } },
      })
      expect((await s.replyTo(1)).response.hookSpecificOutput).toMatchObject({ hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny' })
      expect(seen).toEqual(['Bash', 'PowerShell'])
    })
  })

  it('PreToolUse replies echo the event name they were asked with', async () => {
    const s = await start('gate-renamed.json', { gate: () => ({ action: 'ask', rule: PUSH_RULE }) })
    expect((await s.replyToId('h-gate')).response.hookSpecificOutput.hookEventName).toBe('PreToolUseV2')
  })

  it('AskUserQuestion opens a question card and returns the answers in updatedInput', async () => {
    const s = await start('question.json')
    const d = await s.opened()
    expect(d.kind).toBe('question')
    s.conn.answer(d.id, { kind: 'answers', answers: { 'Colour?': 'Red, Blue' } })
    const res = (await s.replyTo(1)).response
    expect(res.behavior).toBe('allow')
    expect(res.updatedInput.answers).toEqual({ 'Colour?': 'Red, Blue' })
    expect(res.updatedInput.questions[0].question).toBe('Colour?')
  })

  it('permission suggestions: labelled, returned unchanged on always-allow, hidden when suppressed', async () => {
    const s = await start('permission.json')
    const d1 = await s.opened(1)
    expect(d1).toMatchObject({ kind: 'permission', toolName: 'Write', reason: 'Write needs approval', suggestionLabel: 'saved to .claude/settings.local.json' })
    const suggestions = [{ type: 'addRules', destination: 'localSettings', behavior: 'allow', rules: [{ toolName: 'Write' }] }]
    expect(d1.suggestions).toEqual(suggestions)
    s.conn.answer(d1.id, { kind: 'allow', alwaysAllow: true })
    expect((await s.replyTo(1)).response).toEqual({ behavior: 'allow', updatedInput: { file_path: 'notes.txt', content: 'hi' }, updatedPermissions: suggestions })

    const d2 = await s.opened(2)
    expect(d2.suggestions).toBeUndefined()
    expect(d2.suggestionLabel).toBeUndefined()
    s.conn.answer(d2.id, { kind: 'deny' })
    expect((await s.replyTo(2)).response).toEqual({ behavior: 'deny', message: 'The user denied this in Sennit.' })
  })

  describe('a permission decision names the tool call that asked', () => {
    const openedFrom = async (requestExtra: object): Promise<Decision> => {
      const script = `
        const rl = require('readline').createInterface({ input: process.stdin })
        rl.once('line', (l) => {
          const id = JSON.parse(l).request_id
          process.stdout.write([
            { type: 'control_response', response: { subtype: 'success', request_id: id,
              response: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337' } } },
            { type: 'control_request', request_id: 'r-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, ...${JSON.stringify(requestExtra)} } },
          ].map((f) => JSON.stringify(f) + '\\n').join(''))
        })
        rl.on('close', () => process.exit(0))`
      const launch: ClaudeLaunch = { command: process.execPath, prefixArgs: ['-e', script, '--'], cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
      const events: NormalizedEvent[] = []
      const conn = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: (e) => events.push(e), sessionId: 's' })
      live.push(conn)
      return waitFor(() => {
        const open = events.find((e) => e.type === 'decision.open')
        return open && (open as { decision: Decision }).decision
      }, 'decision.open')
    }

    it('carries the request tool_use_id as toolUseId', async () => {
      expect(await openedFrom({ tool_use_id: 't' })).toMatchObject({ kind: 'permission', toolUseId: 't' })
    })

    it('has no toolUseId when the request names none', async () => {
      expect(await openedFrom({})).not.toHaveProperty('toolUseId')
    })
  })

  it('elicitation opens an other card and always declines; unknown requests get an error', async () => {
    const s = await start('elicitation.json')
    const d = await s.opened()
    expect(d).toMatchObject({ kind: 'other', reason: 'Pick a project' })
    expect((await s.replyToId('m-1'))).toEqual({ subtype: 'error', request_id: 'm-1', error: 'Sennit does not support mystery_request' })
    expect(s.events).toContainEqual({ type: 'notice', level: 'warning', text: 'Sennit does not support mystery_request' })
    s.conn.answer(d.id, { kind: 'allow' })
    expect((await s.replyToId('el-1')).response).toEqual({ action: 'decline' })
  })

  it('records what was decided when a decision is answered', async () => {
    const closedOf = (s: { events: { type: string }[] }, id: string) => s.events.find((e) => e.type === 'decision.closed' && (e as { id?: string }).id === id)
    const s = await start('permission.json')
    const d1 = await s.opened(1)
    s.conn.answer(d1.id, { kind: 'allow', alwaysAllow: true })
    expect(closedOf(s, d1.id)).toEqual({ type: 'decision.closed', id: d1.id, how: 'answered', outcome: { kind: 'allow', always: true } })
    const d2 = await s.opened(2)
    s.conn.answer(d2.id, { kind: 'deny' })
    // The default deny text goes to Claude; it is not the user's note.
    expect(closedOf(s, d2.id)).toEqual({ type: 'decision.closed', id: d2.id, how: 'answered', outcome: { kind: 'deny' } })

    const t = await start('permission.json')
    const e1 = await t.opened(1)
    t.conn.answer(e1.id, { kind: 'deny', message: 'Use npm run clean' })
    expect(closedOf(t, e1.id)).toMatchObject({ outcome: { kind: 'deny', message: 'Use npm run clean' } })

    const q = await start('question.json')
    const dq = await q.opened()
    q.conn.answer(dq.id, { kind: 'answers', answers: { 'Open a PR?': 'Yes, as a draft' } })
    expect(closedOf(q, dq.id)).toMatchObject({ outcome: { kind: 'answers', answers: { 'Open a PR?': 'Yes, as a draft' } } })

    const el = await start('elicitation.json')
    const de = await el.opened()
    el.conn.answer(de.id, { kind: 'allow' })
    expect(closedOf(el, de.id)).toMatchObject({ outcome: { kind: 'deny' } })
  })

  it('records no outcome for a withdrawn decision', async () => {
    const s = await start('cancel.json')
    await s.opened()
    await waitFor(() => s.events.some((e) => e.type === 'decision.closed'), 'withdrawal')
    expect(s.events.find((e) => e.type === 'decision.closed')).not.toHaveProperty('outcome')
  })

  it('control_cancel_request withdraws the open decision', async () => {
    const s = await start('cancel.json')
    const d = await s.opened()
    await waitFor(() => s.events.some((e) => e.type === 'decision.closed'), 'withdrawal')
    expect(s.events).toContainEqual({ type: 'decision.closed', id: d.id, how: 'withdrawn' })
    expect(() => s.conn.answer(d.id, { kind: 'deny' })).toThrow('decision not open')
  })

  it('a crash withdraws open decisions, then reports session.exited with the stderr tail', async () => {
    const s = await start('crash.json')
    const exit = await s.conn.exited
    expect(exit.code).toBe(1)
    expect(exit.stderrTail).toContain('boom')
    const tail = s.events.slice(-2)
    expect(tail[0]).toMatchObject({ type: 'decision.closed', how: 'withdrawn' })
    expect(tail[1]).toMatchObject({ type: 'session.exited', code: 1 })
    expect(() => s.conn.send('m2', 'hello?', 'next')).toThrow('session not running')
    expect(() => s.conn.answer((tail[0] as { id: string }).id, { kind: 'allow' })).toThrow('session not running')
    await expect(s.conn.interrupt()).rejects.toThrow('session not running')
  })

  it('interrupt resolves on the reply; cancelMessage sends cancel_async_message', async () => {
    const s = await start('hello.json')
    await s.conn.interrupt()
    await s.conn.cancelMessage('m9')
    const t = await s.transcript()
    expect(t.some((f) => f.request?.subtype === 'interrupt')).toBe(true)
    expect(t.find((f) => f.request?.subtype === 'cancel_async_message')?.request).toEqual({ subtype: 'cancel_async_message', message_uuid: 'm9' })
  })

  it('setModel sends set_model and resolves the resolved id', async () => {
    const s = await start(await scenario([], { controlReplies: { set_model: { model: 'claude-sonnet-5-5' } } }))
    expect(await s.conn.setModel('sonnet')).toBe('claude-sonnet-5-5')
    const t = await s.transcript()
    expect(t.find((f) => f.request?.subtype === 'set_model')?.request).toEqual({ subtype: 'set_model', model: 'sonnet' })
  })

  it('setEffort sends apply_flag_settings with the level, or null for the default', async () => {
    const s = await start('hello.json')
    await s.conn.setEffort('high')
    await s.conn.setEffort(null)
    const t = (await s.transcript()).filter((f) => f.request?.subtype === 'apply_flag_settings').map((f) => f.request)
    expect(t).toEqual([
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } },
      { subtype: 'apply_flag_settings', settings: { effortLevel: null } },
    ])
  })

  it('setPermissionMode sends set_permission_mode and resolves the mode', async () => {
    const s = await start(await scenario([], { controlReplies: { set_permission_mode: { mode: 'plan' } } }))
    expect(await s.conn.setPermissionMode('plan')).toBe('plan')
    const t = await s.transcript()
    expect(t.find((f) => f.request?.subtype === 'set_permission_mode')?.request).toEqual({ subtype: 'set_permission_mode', mode: 'plan' })
  })

  it('setPermissionMode rejects with the refusal text', async () => {
    const s = await start(await scenario([], { controlReplies: { 'set_permission_mode!error': 'Cannot set permission mode' } }))
    await expect(s.conn.setPermissionMode('plan')).rejects.toThrow('Cannot set permission mode')
  })

  it('stopTask sends stop_task with the task id', async () => {
    const s = await start('hello.json')
    await s.conn.stopTask('b1')
    const t = await s.transcript()
    expect(t.find((f) => f.request?.subtype === 'stop_task')?.request).toEqual({ subtype: 'stop_task', task_id: 'b1' })
  })

  it('taskOutput returns the tail, plain text', async () => {
    const s = await start(await scenario([], {
      controlReplies: { get_task_output: { output: '\u001b[32mready\u001b[0m\n10%\r55%\r100%\n', total_bytes: 9000, truncated: true } },
    }))
    expect(await s.conn.taskOutput('b1')).toEqual({ output: 'ready\n100%\n', totalBytes: 9000, truncated: true })
    const t = await s.transcript()
    expect(t.find((f) => f.request?.subtype === 'get_task_output')?.request).toEqual({ subtype: 'get_task_output', task_id: 'b1' })
  })

  it('taskOutput rejects when Claude refuses', async () => {
    const s = await start(await scenario([], { controlReplies: { 'get_task_output!error': 'not a shell task' } }))
    await expect(s.conn.taskOutput('b1')).rejects.toThrow('not a shell task')
  })

  describe('stopping a turn', () => {
    const turnEnds = (events: NormalizedEvent[]) => events.filter((e) => e.type === 'turn.done')
    const running = (events: NormalizedEvent[]) => waitFor(() => events.some((e) => e.type === 'state' && e.state === 'running'), 'running')

    it('Interrupt and send during a turn writes the interrupt before the message', async () => {
      const s = await start('interrupt.json')
      s.conn.send('m1', 'run it', 'next')
      await running(s.events)
      s.conn.send('m2', 'stop, do this instead', 'now')
      await waitFor(() => turnEnds(s.events).length === 2, 'both turns')
      const t = await s.transcript()
      const interrupt = t.findIndex((f) => f.request?.subtype === 'interrupt')
      const message = t.findIndex((f) => f.type === 'user' && f.uuid === 'm2')
      expect(interrupt).toBeGreaterThanOrEqual(0)
      expect(interrupt).toBeLessThan(message)
    })

    it('a turn ended by an interrupt is stopped, and a later failure is not', async () => {
      const s = await start('interrupt.json')
      s.conn.send('m1', 'run it', 'next')
      await running(s.events)
      await s.conn.interrupt()
      await waitFor(() => turnEnds(s.events).length === 1, 'the stopped turn')
      s.conn.send('m2', 'again', 'next')
      await waitFor(() => turnEnds(s.events).length === 2, 'the failed turn')
      const [stopped, failed] = turnEnds(s.events)
      expect(stopped).toMatchObject({ ok: false, stopped: true })
      expect(failed).toMatchObject({ ok: false, error: 'error_during_execution' })
      expect(failed).not.toHaveProperty('stopped')
    })

    // Claude 2.1.337 goes from the stopped turn straight into the message's turn with no idle in between.
    it('stopping the turn an Interrupt and send started is a stop too', async () => {
      const s = await start('interrupt-back-to-back.json')
      s.conn.send('m1', 'run it', 'next')
      await running(s.events)
      s.conn.send('m2', 'do this instead', 'now')
      await waitFor(() => turnEnds(s.events).length === 1, 'the first stop')
      await s.conn.interrupt()
      await waitFor(() => turnEnds(s.events).length === 2, 'the second stop')
      expect(turnEnds(s.events)).toEqual([
        expect.objectContaining({ stopped: true }),
        expect.objectContaining({ stopped: true }),
      ])
    })

    it('a "now" message while idle sends no interrupt', async () => {
      const s = await start('hello.json')
      s.conn.send('m1', 'yo', 'now')
      await waitFor(() => s.events.some((e) => e.type === 'turn.done'), 'turn.done')
      expect((await s.transcript()).some((f) => f.request?.subtype === 'interrupt')).toBe(false)
    })

    it('an interrupt while idle does not mark the next failed turn as stopped', async () => {
      const s = await start('interrupt.json')
      await s.conn.interrupt() // idle: nothing to stop. The fake consumes it at its `expect: interrupt` step.
      s.conn.send('m1', 'run it', 'next')
      await waitFor(() => turnEnds(s.events).length === 1, 'turn.done')
      expect(turnEnds(s.events)[0]).not.toHaveProperty('stopped')
    })
  })

  /**
   * Start a scenario expected to be refused; returns the error, every onEvent call, and the fake's pid.
   * With `giveUp`, the start-up timeout never runs on its own: the test fires it once the fake has started.
   */
  async function refused(scenario: string, giveUp = false) {
    const { fake, launch } = launchFor(scenario)
    const events: NormalizedEvent[] = []
    const raw: unknown[] = []
    let fire: (() => void) | undefined
    const started = startClaude(launch, {
      gate: () => ({ action: 'allow' }), onEvent: (e) => events.push(e), onRaw: (_d, f) => raw.push(f), sessionId: 's', stopGraceMs: 50,
      ...(giveUp ? { startupTimer: (f: () => void) => { fire = f; return undefined } } : {}),
    }).catch((e) => e)
    if (giveUp) {
      await waitFor(async () => (await readTranscript(fake.transcript).catch(() => []))[0], 'the fake to start')
      fire!()
    }
    const err = await started
    const [head] = await readTranscript(fake.transcript)
    return { err, events, raw, pid: head.pid as number }
  }

  it('refuses a CLI that cannot guarantee blocking hooks, and stops it', async () => {
    const r = await refused('refuse-no-block.json')
    expect(r.err).toBeInstanceOf(StartupRefused)
    expect(r.err.reason).toBe('hooks_not_guaranteed')
    expect(pidAlive(r.pid)).toBe(false)
  })

  it('refuses a CLI whose reply lacks hooks_applied', async () => {
    const r = await refused('refuse-no-hooks-applied.json')
    expect(r.err).toBeInstanceOf(StartupRefused)
    expect(r.err.reason).toBe('hooks_not_guaranteed')
    expect(r.err.detail).toContain('hooks_applied: null')
  })

  it('refuses a CLI older than the minimum and emits no events for it at all', async () => {
    const r = await refused('old-version.json')
    expect(r.err).toBeInstanceOf(StartupRefused)
    expect(r.err.reason).toBe('cli_too_old')
    expect(r.err.detail).toContain('2.1.300')
    expect(r.events).toEqual([])
    // The fake's frames after the reply were still read: onRaw sees everything.
    expect(r.raw).toContainEqual(expect.objectContaining({ type: 'control_request', request: expect.objectContaining({ subtype: 'can_use_tool' }) }))
  })

  it('gives up on a CLI that never answers initialize, and kills it', async () => {
    const r = await refused('no-init-reply.json', true)
    expect(r.err).toBeInstanceOf(StartupRefused)
    expect(r.err.reason).toBe('exited')
    expect(r.err.message).toBe('Claude did not finish start-up within 60 s')
    expect(pidAlive(r.pid)).toBe(false)
    expect(r.events).toEqual([])
  })

  it('emits session.ready before any event from frames that follow the init reply', async () => {
    const s = await start('early-frames.json')
    await waitFor(() => s.events.some((e) => e.type === 'decision.open'), 'decision.open')
    expect(s.events.map((e) => e.type)).toEqual(['session.ready', 'session.info', 'notice', 'decision.open'])
  })

  it('emits session.ready first even when the init reply and later frames arrive in one write', async () => {
    const script = `
      const rl = require('readline').createInterface({ input: process.stdin })
      rl.once('line', (l) => {
        const id = JSON.parse(l).request_id
        process.stdout.write([
          { type: 'control_response', response: { subtype: 'success', request_id: id,
            response: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337' } } },
          { type: 'system', subtype: 'informational', content: 'same chunk', level: 'info' },
          { type: 'control_request', request_id: 'r-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 't', input: {} } },
        ].map((f) => JSON.stringify(f) + '\\n').join(''))
      })
      rl.on('close', () => process.exit(0))`
    const launch: ClaudeLaunch = { command: process.execPath, prefixArgs: ['-e', script, '--'], cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
    const events: NormalizedEvent[] = []
    const conn = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: (e) => events.push(e), sessionId: 's' })
    live.push(conn)
    await waitFor(() => events.some((e) => e.type === 'decision.open'), 'decision.open')
    expect(events.map((e) => e.type)).toEqual(['session.ready', 'notice', 'decision.open'])
  })

  it('an unrecognised gate verdict asks', async () => {
    const s = await start('gate.json', { gate: () => ({ action: 'maybe' }) as unknown as GateVerdict })
    expect((await s.replyTo(1)).response.hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sennit gate: Bash',
    })
  })

  it('the gate callback is gated even if its event is renamed; other callbacks pass through', async () => {
    const calls: Array<{ toolUseId: string }> = []
    const s = await start('gate-renamed.json', { gate: (c) => { calls.push(c); return { action: 'ask', rule: PUSH_RULE } } })
    expect((await s.replyToId('h-other')).response).toEqual({})
    expect((await s.replyToId('h-gate')).response.hookSpecificOutput.permissionDecision).toBe('ask')
    expect(calls).toEqual([expect.objectContaining({ toolName: 'Bash', toolUseId: 'tu9' })])
    expect(await s.opened()).toMatchObject({ kind: 'gate', gateRule: PUSH_RULE })
  })

  it('reports a child that dies before initialize as exited, with its stderr', async () => {
    const launch: ClaudeLaunch = {
      command: process.execPath, prefixArgs: ['-e', "process.stderr.write('\\u001b[31mnot logged in\\u001b[0m\\n'); process.exit(2)", '--'],
      cwd: process.cwd(), model: 'haiku', permissionMode: 'default',
    }
    const err = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: () => {}, sessionId: 's' }).catch((e) => e)
    expect(err).toBeInstanceOf(StartupRefused)
    expect(err.reason).toBe('exited')
    expect(err.detail).toBe('not logged in\n')
  })

  it('reassembles frames split across chunks and drops non-JSON lines to onRaw', async () => {
    const script = `
      const rl = require('readline').createInterface({ input: process.stdin })
      process.stdout.write('not json at all\\n')
      rl.once('line', (l) => {
        const id = JSON.parse(l).request_id
        const reply = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id,
          response: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337' } } }) + '\\n'
        const note = (t) => JSON.stringify({ type: 'system', subtype: 'informational', content: t, level: 'info' }) + '\\n'
        process.stdout.write(reply.slice(0, 20))
        setTimeout(() => process.stdout.write(reply.slice(20) + note('one') + note('two')), 50)
      })
      rl.on('close', () => process.exit(0))`
    const launch: ClaudeLaunch = { command: process.execPath, prefixArgs: ['-e', script, '--'], cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
    const events: NormalizedEvent[] = []
    const raw: unknown[] = []
    const conn = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: (e) => events.push(e), onRaw: (_d, f) => raw.push(f), sessionId: 's' })
    live.push(conn)
    expect(raw).toContain('not json at all')
    await waitFor(() => events.filter((e) => e.type === 'notice').length === 2, 'two notices')
    expect(events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text)).toEqual(['one', 'two'])
    await conn.stop()
    expect((await conn.exited).code).toBe(0)
  })

  describe('R21: exits noticed and control requests that give up', () => {
    const INIT_REPLY = `
      const rl = require('readline').createInterface({ input: process.stdin })
      rl.once('line', (l) => {
        const id = JSON.parse(l).request_id
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id,
          response: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337' } } }) + '\\n')
        rl.on('line', onLine)
      })`

    it('reports the exit through the grace timer when the child exits but a grandchild keeps stdout open', async () => {
      // On 'die' the child starts a grandchild that inherits stdout/stderr (so 'close' never comes), prints its pid, exits 7.
      const script = `${INIT_REPLY}
        function onLine(l) {
          const g = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: process.platform === 'win32' /* POSIX: stay in the process group killTree signals */ })
          process.stdout.write(JSON.stringify({ type: 'system', subtype: 'informational', content: 'grandchild ' + g.pid, level: 'info' }) + '\\n', () => process.exit(7))
        }`
      const launch: ClaudeLaunch = { command: process.execPath, prefixArgs: ['-e', script, '--'], cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
      const events: NormalizedEvent[] = []
      const conn = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: (e) => events.push(e), sessionId: 's', exitGraceMs: 50 })
      live.push(conn)
      conn.send('m1', 'die', 'next')
      const note = await waitFor(() => events.find((e) => e.type === 'notice'), 'grandchild pid')
      const grandchild = Number((note as { text: string }).text.split(' ')[1])
      try {
        const exit = await conn.exited
        expect(exit.code).toBe(7)
        expect(exit.via).toBe('grace') // 'close' could not fire while the grandchild held the streams: the grace timer ended the wait
        await waitFor(() => !pidAlive(grandchild), 'grandchild cleaned up once Claude is gone') // finish() now kills what Claude left
        expect(events[events.length - 1]).toMatchObject({ type: 'session.exited', code: 7 })
        expect(events.filter((e) => e.type === 'session.exited')).toHaveLength(1)
        expect(() => conn.send('m2', 'x', 'next')).toThrow('session not running')
      } finally {
        try { process.kill(grandchild) } catch { /* already gone */ }
      }
    })

    it('reports the exit through close when the streams end with the child', async () => {
      const s = await start('hello.json')
      await s.conn.stop()
      expect((await s.conn.exited).via).toBe('close')
    })

    it('interrupt and cancelMessage give up when Claude never answers', async () => {
      const script = `${INIT_REPLY}
        function onLine() {}`
      const launch: ClaudeLaunch = { command: process.execPath, prefixArgs: ['-e', script, '--'], cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
      const conn = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: () => {}, sessionId: 's', controlTimeoutMs: 50 })
      live.push(conn)
      await expect(conn.interrupt()).rejects.toThrow('Claude did not answer the interrupt within 0.05 s')
      await expect(conn.cancelMessage('m1')).rejects.toThrow('Claude did not answer the cancel request within 0.05 s')
      expect(pidAlive(conn.pid)).toBe(true) // giving up does not kill the process
    })
  })

  it('reports a command that cannot be spawned as exited', async () => {
    const launch: ClaudeLaunch = { command: 'definitely-not-claude-xyz', cwd: process.cwd(), model: 'haiku', permissionMode: 'default' }
    const err = await startClaude(launch, { gate: () => ({ action: 'allow' }), onEvent: () => {}, sessionId: 's' }).catch((e) => e)
    expect(err).toBeInstanceOf(StartupRefused)
    expect(err.reason).toBe('exited')
    expect(err.detail).toContain('ENOENT')
  })

  it('stop() kills a child that ignores EOF once graceMs has passed', async () => {
    const s = await start('ignore-eof.json')
    await s.conn.stop(50)
    expect(pidAlive(s.conn.pid)).toBe(false)
    expect(s.events[s.events.length - 1]).toMatchObject({ type: 'session.exited', reason: 'stopped' })
    await s.conn.stop()
  })
})

describe('process cleanup', () => {
  const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  let leftover: number | undefined
  afterEach(() => {
    if (leftover !== undefined) { try { process.kill(leftover) } catch { /* gone */ } }
    leftover = undefined
  })
  it('stop() leaves nothing behind when Claude exits promptly but left a grandchild', async () => {
    const { conn, transcript } = await start('grandchild.json')
    const gpid = await waitFor(async () => (await transcript()).find((f) => f.grandchildPid)?.grandchildPid, 'the grandchild pid')
    leftover = gpid
    await conn.stop(500)
    await waitFor(() => !isAlive(gpid), 'grandchild gone')
  })
  it('falls back to killTree when the job cannot take Claude', async () => {
    let closed = 0
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { launch } = launchFor('ignore-eof.json')
      const conn = await startClaude(launch, {
        gate: () => ({ action: 'allow' }), onEvent: () => {}, sessionId: 's',
        createJob: () => ({ assign: () => false, close: () => { closed++ } }),
      })
      live.push(conn)
      expect(closed).toBe(1)
      expect(warn).toHaveBeenCalledOnce()
      await conn.stop(50) // ignores EOF: only killTree ends it
      expect(pidAlive(conn.pid)).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('sennit tools', () => {
  const initFrame = (t: any[]) => t.find((f) => f.type === 'control_request' && f.request?.subtype === 'initialize')
  const host = (call = vi.fn(async () => ({ ok: true, text: 'saved' }) as ToolResult)): ToolHost => ({
    tools: () => [{ name: 'save_note', description: 'Save a note', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }],
    call,
  })
  const callStep = (name = 'save_note', allowError = false) => ({ mcp: { method: 'tools/call', params: { name, arguments: { text: 'hi' }, _meta: { 'claudecode/toolUseId': 'toolu_1' } } }, ...(allowError ? { allowError } : {}) })

  it('registers the server only when tools are given', async () => {
    const a = await start(await scenario([]), {})
    const b = await start(await scenario([]), { tools: host() })
    expect(initFrame(await a.transcript()).request.sdkMcpServers).toBeUndefined()
    expect(initFrame(await b.transcript()).request.sdkMcpServers).toEqual(['sennit'])
  })

  it('answers the handshake, tools/list and tools/call', async () => {
    const call = vi.fn(async () => ({ ok: true, text: 'saved' }) as ToolResult)
    const s = await start(await scenario([
      { mcp: { method: 'initialize', params: { protocolVersion: '2025-11-25' } } },
      { mcp: { method: 'notifications/initialized', notification: true } },
      { mcp: { method: 'tools/list' } },
      callStep(),
      { mcp: { method: 'resources/list' } },
    ]), { tools: host(call) })
    const init = (await s.replyTo(1)).response.mcp_response
    expect(init.result).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'sennit' } })
    expect((await s.replyTo(2)).response.mcp_response).toEqual({ jsonrpc: '2.0', result: {}, id: 0 })
    expect((await s.replyTo(3)).response.mcp_response.result.tools[0].name).toBe('save_note')
    expect((await s.replyTo(4)).response.mcp_response.result).toEqual({ content: [{ type: 'text', text: 'saved' }] })
    expect(call).toHaveBeenCalledWith('save_note', { text: 'hi' }, { toolUseId: 'toolu_1' })
    expect((await s.replyTo(5)).response.mcp_response.error.code).toBe(-32601)
  })

  it('turns a failed or throwing call into isError', async () => {
    const failing = vi.fn(async () => ({ ok: false, error: 'no tasks' }) as ToolResult)
    const a = await start(await scenario([callStep('save_note', true)]), { tools: host(failing) })
    expect((await a.replyTo(1)).response.mcp_response.result).toEqual({ isError: true, content: [{ type: 'text', text: 'no tasks' }] })
    const throwing = vi.fn(async (): Promise<ToolResult> => { throw new Error('boom') })
    const b = await start(await scenario([callStep('save_note', true)]), { tools: host(throwing) })
    const r = (await b.replyTo(1)).response.mcp_response.result
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('boom')
  })

  it('answers a JSON-RPC error when tools() throws, and keeps working', async () => {
    const h = host()
    h.tools = () => { throw new Error('no list') }
    const s = await start(await scenario([{ mcp: { method: 'tools/list' } }, callStep()]), { tools: h })
    const r = (await s.replyTo(1)).response.mcp_response
    expect(r.error.code).toBe(-32603)
    expect(r.error.message).toContain('no list')
    expect((await s.replyTo(2)).response.mcp_response.result.content[0].text).toBe('saved')
  })

  it('answers isError when the host returns a malformed result, and keeps working', async () => {
    const bad = vi.fn(async () => undefined as unknown as ToolResult)
    const s = await start(await scenario([callStep('save_note', true), { mcp: { method: 'tools/list' } }]), { tools: host(bad) })
    const r = (await s.replyTo(1)).response.mcp_response.result
    expect(r.isError).toBe(true)
    expect((await s.replyTo(2)).response.mcp_response.result.tools[0].name).toBe('save_note')
  })

  it('refuses another server name, and any server when no tools are given, with a control error', async () => {
    const a = await start(await scenario([{ mcp: { method: 'tools/list' }, server: 'other' }]), { tools: host() })
    expect((await a.replyTo(1)).subtype).toBe('error')
    const b = await start(await scenario([{ mcp: { method: 'tools/list' } }]), {})
    expect((await b.replyTo(1)).subtype).toBe('error')
    expect(b.events.some((e) => e.type === 'notice')).toBe(false)
  })
})
