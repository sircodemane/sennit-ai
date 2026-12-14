import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { EventEnvelope, NewSessionRequest, NormalizedEvent, ServerEvent, SessionSettingsChange, SessionState, Settings } from '../../shared/types.ts'
import { fakeLaunch, readTranscript, tmpHome } from '../../test/helpers.ts'
import { waitFor } from '../../test/wait.ts'
import { openStore } from '../db/migrations.ts'
import { sessionDir } from '../paths.ts'
import { ProjectStore } from '../store/projects.ts'
import { SessionLog } from '../store/session-log.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { loadSettings } from '../store/settings.ts'
import { startClaude } from '../claude/connection.ts'
import type { ToolHost } from '../claude/connection.ts'
import { Inbox } from './inbox.ts'
import { SessionManager, SettingsRefused } from './manager.ts'
import type { SessionManagerDeps } from './manager.ts'

const MINUTE = 60_000

const managers: SessionManager[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(managers.splice(0).map((m) => m.shutdown()))
  for (const c of cleanups.splice(0).reverse()) await c()
})

/** A manager on a temp home with one project; each Claude start takes the next scenario (the last one repeats). */
async function setup(scenarios: string[], opts: {
  home?: string
  branchOf?: (dir: string) => Promise<string | undefined>
  workflowLaunch?: SessionManagerDeps['workflowLaunch']
  plainLaunch?: SessionManagerDeps['plainLaunch']
  repairCrash?: SessionManagerDeps['repairCrash']
  /** Awaited by each Claude start after it has read the session's meta, to hold a launch. */
  beforeLaunch?: () => Promise<void>
  /** Starts Claude instead of `startClaude` itself. */
  start?: SessionManagerDeps['start']
} = {}) {
  let home = opts.home
  if (!home) {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    home = tmp.dir
  }
  const projectDir = path.join(home, 'project')
  await fs.mkdir(projectDir, { recursive: true })
  const db = openStore(home)
  cleanups.push(async () => db.close())
  const projects = ProjectStore.load(db)
  const project = await projects.add(projectDir)
  const settings: Settings = loadSettings(db)
  const inbox = new Inbox()
  const events: ServerEvent[] = []
  const launches: ReturnType<typeof fakeLaunch>[] = []
  /** The meta each Claude start was for. */
  const launchedFor: SessionMeta[] = []
  const queue = [...scenarios]
  const manager = new SessionManager({
    home,
    db,
    projects,
    settings: () => settings,
    saveCache: async (c) => { settings.cache = c },
    claudeCommand: async (meta) => {
      launchedFor.push(meta)
      if (opts.beforeLaunch) await opts.beforeLaunch() // only then: an extra tick would let a shutdown in before the spawn
      const fake = fakeLaunch(queue.length > 1 ? queue.shift()! : queue[0])
      launches.push(fake)
      cleanups.push(() => fs.rm(fake.transcript, { force: true }))
      return fake
    },
    inbox,
    broadcast: (e) => events.push(e),
    branchOf: opts.branchOf ?? (async () => undefined),
    ...(opts.workflowLaunch ? { workflowLaunch: opts.workflowLaunch } : {}),
    ...(opts.plainLaunch ? { plainLaunch: opts.plainLaunch } : {}),
    ...(opts.repairCrash ? { repairCrash: opts.repairCrash } : {}),
    ...(opts.start ? { start: opts.start } : {}),
  })
  managers.push(manager)
  const request = (extra: Partial<NewSessionRequest> = {}): NewSessionRequest =>
    ({ projectId: project.id, cwd: project.path, model: 'haiku', permissionMode: 'default', ...extra })
  const stateIs = (id: string, state: SessionState) => waitFor(() => manager.get(id)?.state === state && manager.get(id), `state ${state}`)
  /** The states broadcast for a session, with repeats collapsed. */
  const statesSeen = (id: string) => events
    .filter((e): e is Extract<ServerEvent, { type: 'session.updated' }> => e.type === 'session.updated' && e.session.id === id)
    .map((e) => e.session.state)
    .filter((s, i, all) => i === 0 || all[i - 1] !== s)
  const transcript = (n: number) => readTranscript(launches[n].transcript)
  const userFrames = async (n: number) => (await transcript(n)).filter((f) => f.type === 'user')
  return { home, db, project, settings, inbox, events, launches, launchedFor, manager, request, stateIs, statesSeen, transcript, userFrames }
}

/** Write a session's log straight to the store, as an earlier Sennit would have left it. */
async function writeLog(h: Awaited<ReturnType<typeof setup>>, events: NormalizedEvent[], id = randomUUID()): Promise<string> {
  const now = new Date().toISOString()
  const log = await SessionLog.create(h.db, h.home, {
    id, projectId: h.project.id, title: 'Earlier', cwd: h.project.path, model: 'haiku', permissionMode: 'default', createdAt: now, lastActiveAt: now,
  })
  for (const event of events) log.append(event)
  await log.close()
  return id
}

/** A fake Claude scenario in a temp file, with a valid initialize reply (`models` for the cache). */
async function scenario(steps: unknown[], extra: Record<string, unknown> = {}, models: unknown[] = []): Promise<string> {
  const file = path.join(os.tmpdir(), `sennit-scenario-${randomUUID()}.json`)
  await fs.writeFile(file, JSON.stringify({
    initialize: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337', account: { email: 'test@example.invalid' }, models },
    steps,
    ...extra,
  }))
  cleanups.push(() => fs.rm(file, { force: true }))
  return file
}

const ready: NormalizedEvent = { type: 'session.ready', claudeSessionId: 'c1', cliVersion: '1', account: null, models: [] }
const decisionOpen = (sessionId: string, id: string): NormalizedEvent => ({
  type: 'decision.open', decision: { id, sessionId, createdAt: new Date().toISOString(), kind: 'permission', toolName: 'Bash', input: {} },
})

const pidAlive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('SessionManager', { timeout: 60_000 }, () => {
  it("claudeCommand receives the session's meta", async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    await h.stateIs(created.id, 'done_unread')
    expect(h.launchedFor).toEqual([expect.objectContaining({ id: created.id, title: created.title, cwd: h.project.path, model: 'haiku' })])
  })

  it('launches with the thinking summaries and suggestions settings when they are on', async () => {
    const h = await setup(['turn.json'])
    h.settings.launch = { thinkingSummaries: true, promptSuggestions: true }
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    await h.stateIs(created.id, 'done_unread')
    const [head] = await h.transcript(0)
    expect(head.argv).toContain('{"showThinkingSummaries":true}')
    expect(head.argv).toContain('--prompt-suggestions')
  })

  it('passes only the known launch options to Claude, whatever else settings hold', async () => {
    const h = await setup(['turn.json'])
    h.settings.launch = { thinkingSummaries: false, promptSuggestions: false, permissionMode: 'plan' } as Settings['launch']
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    await h.stateIs(created.id, 'done_unread')
    const [head] = await h.transcript(0)
    expect(head.argv[head.argv.indexOf('--permission-mode') + 1]).toBe('default')
  })

  it('launches a workflow session with its brief, allowed tools, tool host and role rules', async () => {
    const host: ToolHost = { tools: () => [{ name: 'save_tasks', description: 'd', inputSchema: { type: 'object' } }], call: async () => ({ ok: true, text: 'ok' }) }
    const t = await setup(['gate-skill.json'], { workflowLaunch: () => ({ briefFile: '/b/planning.md', allowedTools: ['mcp__sennit__save_tasks'], tools: host }) })
    const s = await t.manager.create(t.request({ prompt: 'plan', title: 'CSV · planning', workflow: { featureId: 'f', role: 'planning', kind: 'planning' } }))
    expect(s.title).toBe('CSV · planning')
    expect(s.workflow).toEqual({ featureId: 'f', role: 'planning', kind: 'planning' })
    const head = (await waitFor(async () => (await t.transcript(0).catch(() => [])).length > 0 && (await t.transcript(0)), 'transcript'))[0]
    expect(head.argv).toEqual(expect.arrayContaining(['--append-system-prompt-file', '/b/planning.md', '--allowedTools', 'mcp__sennit__save_tasks']))
    const init = await waitFor(async () => (await t.transcript(0)).find((f) => f.type === 'control_request' && f.request?.subtype === 'initialize'), 'initialize')
    expect(init.request.sdkMcpServers).toEqual(['sennit'])
    const reply = await waitFor(async () => (await t.transcript(0)).find((f) => f.type === 'control_response' && f.response?.request_id === 'fake-req-1'), 'hook reply')
    expect(reply.response.response.hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
    expect(t.settings.defaults[t.project.id]).toBeUndefined()
    expect(JSON.stringify(t.settings.gates)).not.toContain('builtin:')
  })

  it('launches a plain session with plainLaunch tools and dirs, and a workflow session without them', async () => {
    const host: ToolHost = { tools: () => [], call: async () => ({ ok: true, text: 'ok' }) }
    const plainLaunch = vi.fn((_meta: SessionMeta) => ({ tools: host, addDirs: ['/p/plugins'], allowedTools: ['mcp__sennit__list_plugins'] }))
    const t = await setup(['turn.json'], {
      plainLaunch,
      workflowLaunch: () => ({ briefFile: '/b/x.md', allowedTools: [], tools: host }),
    })
    const plain = await t.manager.create(t.request({ prompt: 'hi' }))
    await t.stateIs(plain.id, 'done_unread')
    const [head] = await t.transcript(0)
    expect(head.argv).toEqual(expect.arrayContaining(['--add-dir', '/p/plugins', '--allowedTools', 'mcp__sennit__list_plugins']))
    expect(plainLaunch).toHaveBeenCalledWith(expect.objectContaining({ id: plain.id }))
    const init = await waitFor(async () => (await t.transcript(0)).find((f) => f.type === 'control_request' && f.request?.subtype === 'initialize'), 'initialize')
    expect(init.request.sdkMcpServers).toEqual(['sennit'])

    await t.manager.create(t.request({ prompt: 'plan', workflow: { featureId: 'f', role: 'planning', kind: 'planning' } }))
    const [wfHead] = await waitFor(async () => (await t.transcript(1).catch(() => [])).length > 0 && (await t.transcript(1)), 'transcript')
    expect(wfHead.argv).not.toContain('--add-dir')
    expect(plainLaunch).toHaveBeenCalledTimes(1)
  })

  it('ignores a title on a plain session', async () => {
    const t = await setup(['turn.json'])
    const s = await t.manager.create(t.request({ prompt: 'hello there', title: 'ignored' }))
    expect(s.title).toBe('hello there')
    expect(s.workflow).toBeUndefined()
    expect(t.settings.defaults[t.project.id]).toBeDefined()
  })

  it('tags tool gate cards from workflow sessions with their origin', async () => {
    const tag = { featureId: 'f', role: 'implementer' as const, kind: 'implementer' as const, taskId: 't1' }
    const host: ToolHost = { tools: () => [], call: async () => ({ ok: true, text: 'ok' }) }
    const t = await setup(['gate-live.json'], { workflowLaunch: () => ({ briefFile: '/b/x.md', allowedTools: [], tools: host }) })
    t.settings.gates.personal = [{ id: 'g1', tool: 'shell', pattern: 'git push', action: 'ask' }]
    await t.manager.create(t.request({ prompt: 'go', workflow: tag }))
    const d = await waitFor(() => t.inbox.list()[0], 'decision')
    expect(d.origin).toEqual(tag)
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'decision.opened', decision: expect.objectContaining({ id: d.id, origin: tag }) }))
  })

  it('refuses to start a workflow session with no launch for it', async () => {
    const t = await setup(['turn.json'], { workflowLaunch: () => undefined })
    const s = await t.manager.create(t.request({ prompt: 'go', workflow: { featureId: 'gone', role: 'planning', kind: 'planning' } }))
    const failed = await t.stateIs(s.id, 'error')
    expect(failed.error).toBe("Sennit can't run this workflow session: its feature is gone.")
    expect(t.launches.length).toBeLessThanOrEqual(1)
  })

  it('creates a session with a prompt: starting, working, done_unread; viewing makes it idle', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request({ effort: 'low', permissionMode: 'acceptEdits', prompt: 'Say hi\nplease' }))
    expect(created).toMatchObject({ state: 'starting', title: 'Say hi', model: 'haiku', effort: 'low', permissionMode: 'acceptEdits' })
    await h.stateIs(created.id, 'done_unread')

    const seen = h.statesSeen(created.id)
    expect(seen[0]).toBe('starting')
    expect(seen.indexOf('working')).toBeGreaterThan(0)
    expect(seen.indexOf('done_unread')).toBeGreaterThan(seen.indexOf('working'))

    h.manager.markViewed(created.id)
    expect(h.manager.get(created.id)?.state).toBe('idle')
    expect(h.manager.get(created.id)?.claudeSessionId).toBe('fake-session-1')

    const log = (await h.manager.events(created.id)).map((e) => e.event)
    const userAt = log.findIndex((e) => e.type === 'user.message' && e.text === 'Say hi\nplease' && e.mode === 'next')
    const textAt = log.findIndex((e) => e.type === 'assistant.text' && e.text === 'hi')
    expect(userAt).toBeGreaterThanOrEqual(0)
    expect(textAt).toBeGreaterThan(userAt)
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'session.event', sessionId: created.id, envelope: expect.objectContaining({ event: log[textAt] }) }))

    const defaults = { model: 'haiku', effort: 'low', permissionMode: 'acceptEdits' }
    expect(h.settings.defaults[h.project.id]).toEqual(defaults)
    expect(loadSettings(h.db).defaults[h.project.id]).toEqual(defaults)
    expect(h.settings.cache).toEqual({ models: [{ value: 'haiku', displayName: 'Haiku' }], account: { email: 'test@example.invalid' }, cliVersion: '2.1.337' })
  })

  it('reports the tool in flight, then thinking, then nothing when idle', async () => {
    const h = await setup(['activity.json'])
    const created = await h.manager.create(h.request({ prompt: 'go' }))
    const activity = () => h.manager.get(created.id)?.activity
    await waitFor(() => activity()?.kind === 'tool', 'tool activity')
    expect(activity()).toEqual({ kind: 'tool', tool: 'Bash', summary: 'npm test' })
    h.manager.send(created.id, 'next', 'next')
    await waitFor(() => activity()?.kind === 'thinking', 'thinking activity')
    h.manager.send(created.id, 'next', 'next')
    h.manager.send(created.id, 'next', 'next')
    await waitFor(() => h.manager.get(created.id)?.state === 'done_unread', 'turn done')
    expect(activity()).toBeUndefined()
    expect(h.manager.get(created.id)).not.toHaveProperty('activity')
  })

  it('keeps reporting a parallel call still running when the later one finishes first', async () => {
    const h = await setup(['parallel-activity.json'])
    const created = await h.manager.create(h.request({ prompt: 'go' }))
    const activity = () => h.manager.get(created.id)?.activity
    const resultSeen = (id: string) => async () => (await h.manager.events(created.id)).some((e) => e.event.type === 'tool.result' && e.event.id === id)
    await waitFor(() => activity()?.kind === 'tool' && activity(), 'tool activity')
    await waitFor(async () => (await h.manager.events(created.id)).some((e) => e.event.type === 'tool.call' && e.event.id === 'tu2'), 'second call')
    expect(activity()).toEqual({ kind: 'tool', tool: 'Read', summary: 'a.ts' })
    h.manager.send(created.id, 'next', 'next')
    await waitFor(resultSeen('tu2'), 'later result')
    expect(activity()).toEqual({ kind: 'tool', tool: 'Bash', summary: 'npm test' })
    h.manager.send(created.id, 'next', 'next')
    await waitFor(resultSeen('tu1'), 'earlier result')
    expect(activity()).toEqual({ kind: 'thinking' })
    h.manager.send(created.id, 'next', 'next')
    await waitFor(() => h.manager.get(created.id)?.state === 'done_unread', 'turn done')
    expect(activity()).toBeUndefined()
  })

  it('ignores a subagent tool call for activity', async () => {
    const h = await setup(['activity.json'])
    const created = await h.manager.create(h.request({ prompt: 'go' }))
    h.manager.send(created.id, 'a', 'next')
    h.manager.send(created.id, 'b', 'next')
    await waitFor(async () => (await h.manager.events(created.id)).some((e) => e.event.type === 'tool.call' && e.event.id === 'tu3'), 'subagent call')
    expect(h.manager.get(created.id)?.activity).toEqual({ kind: 'tool', tool: 'Agent', summary: 'dig' })
  })

  it('reads the branch of the session folder at start and after each turn', async () => {
    const branchOf = vi.fn().mockResolvedValueOnce('main').mockResolvedValue('fix/stop-status')
    const h = await setup(['turn.json'], { branchOf })
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    await waitFor(() => h.manager.get(created.id)?.branch === 'fix/stop-status', 'branch after the turn')
    expect(branchOf).toHaveBeenCalledWith(created.cwd)
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'session.updated', session: expect.objectContaining({ id: created.id, branch: 'main' }) }))
  })

  it('has no branch when it cannot be read', async () => {
    const h = await setup(['turn.json'], { branchOf: async () => undefined })
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    await h.stateIs(created.id, 'done_unread')
    expect(h.manager.get(created.id)).not.toHaveProperty('branch')
  })

  it('titles a session from the first 60 characters of the first line, else "New session"', async () => {
    const h = await setup(['turn.json'])
    const long = await h.manager.create(h.request({ prompt: `  ${'x'.repeat(80)}  \nmore` }))
    expect(long.title).toBe('x'.repeat(60))
    const blank = await h.manager.create(h.request())
    expect(blank.title).toBe('New session')
    await h.manager.rename(blank.id, 'Renamed')
    expect(h.manager.get(blank.id)?.title).toBe('Renamed')
  })

  it('queues a message sent while starting and writes it to Claude after initialize', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request())
    expect(created.state).toBe('starting')
    const id = h.manager.send(created.id, 'queued hello', 'next')
    await h.stateIs(created.id, 'done_unread')

    const frames = await h.transcript(0)
    const initAt = frames.findIndex((f) => f.type === 'control_request' && f.request?.subtype === 'initialize')
    const userAt = frames.findIndex((f) => f.type === 'user')
    expect(initAt).toBeGreaterThanOrEqual(0)
    expect(userAt).toBeGreaterThan(initAt)
    expect(frames[userAt]).toMatchObject({ uuid: id, priority: 'next', message: { role: 'user', content: 'queued hello' } })
  })

  it('cancels a message still in the local queue without sending it', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request())
    const keep = h.manager.send(created.id, 'keep', 'next')
    const drop = h.manager.send(created.id, 'drop', 'next')
    await h.manager.cancelMessage(created.id, drop)
    await h.stateIs(created.id, 'done_unread')

    expect((await h.userFrames(0)).map((f) => f.uuid)).toEqual([keep])
    const log = (await h.manager.events(created.id)).map((e) => e.event)
    expect(log).toContainEqual({ type: 'user.queue', id: drop, queue: 'cancelled' })
  })

  it('comes back asleep after a shutdown and resumes with --resume on the next send', async () => {
    const h = await setup(['turn.json', 'busy.json'])
    const done = await h.manager.create(h.request({ prompt: 'one' }))
    await h.stateIs(done.id, 'done_unread')
    const busy = await h.manager.create(h.request({ prompt: 'two' }))
    await h.stateIs(busy.id, 'working')
    expect(h.manager.workingCount()).toBe(1)
    h.manager.markViewed(done.id)

    await h.manager.shutdown()
    expect(() => h.manager.send(done.id, 'late', 'next')).toThrow('Sennit is shutting down')
    await expect(h.manager.create(h.request())).rejects.toThrow('Sennit is shutting down')
    for (const n of [0, 1]) expect(pidAlive((await h.transcript(n))[0].pid)).toBe(false)

    const h2 = await setup(['turn.json'], { home: h.home })
    await h2.manager.load()
    expect(h2.manager.list().map((s) => s.id).sort()).toEqual([done.id, busy.id].sort())
    const doneAgain = h2.manager.get(done.id)!
    expect(doneAgain).toMatchObject({ state: 'asleep', claudeSessionId: 'fake-session-1' })
    expect(doneAgain.interruptedByShutdown).toBeUndefined()
    expect(h2.manager.get(busy.id)).toMatchObject({ state: 'asleep', interruptedByShutdown: true })

    h2.manager.send(done.id, 'again', 'next')
    expect(h2.manager.get(done.id)?.state).toBe('starting')
    await h2.stateIs(done.id, 'done_unread')
    const argv: string[] = (await h2.transcript(0))[0].argv
    expect(argv[argv.indexOf('--resume') + 1]).toBe('fake-session-1')
    const texts = (await h2.manager.events(done.id)).flatMap((e) => (e.event.type === 'user.message' ? [e.event.text] : []))
    expect(texts).toEqual(['one', 'again'])

    h2.manager.send(busy.id, 'carry on', 'next')
    expect(h2.manager.get(busy.id)?.interruptedByShutdown).toBeUndefined()
    await h2.stateIs(busy.id, 'done_unread')
  })

  it('goes to error when Claude dies mid-turn, withdraws its decision, and resumes on the next send', async () => {
    const h = await setup(['crash-midturn.json', 'turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'build it' }))
    const decision = await waitFor(() => h.inbox.list()[0], 'decision')
    expect(h.manager.get(created.id)).toMatchObject({ state: 'needs_you', openDecisions: 1 })
    expect(h.events).toContainEqual({ type: 'decision.opened', decision })

    await h.manager.interrupt(created.id) // the fake crashes after the interrupt
    const crashed = await h.stateIs(created.id, 'error')
    expect(crashed.error).toMatch(/^Claude stopped unexpectedly: /)
    expect(crashed.error).toContain('boom: the API connection dropped')
    expect(crashed.openDecisions).toBe(0)
    expect(h.inbox.list()).toEqual([])
    expect(h.events).toContainEqual({ type: 'decision.closed', id: decision.id })
    const log = (await h.manager.events(created.id)).map((e) => e.event)
    expect(log).toContainEqual({ type: 'decision.closed', id: decision.id, how: 'withdrawn' })

    h.manager.send(created.id, 'try again', 'next')
    expect(h.manager.get(created.id)?.error).toBeUndefined()
    await h.stateIs(created.id, 'done_unread')
    const argv: string[] = (await h.transcript(1))[0].argv
    expect(argv[argv.indexOf('--resume') + 1]).toBe('fake-session-crash-midturn')
  })

  it('goes to error when start-up is refused, then retries and flushes every queued message in order', async () => {
    const h = await setup(['refuse-no-block.json', 'turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'first' }))
    const refused = await h.stateIs(created.id, 'error')
    expect(refused.error).toContain('cannot guarantee')
    expect(refused.error).toContain('hook_on_failure_supported')

    h.manager.send(created.id, 'second', 'later')
    await h.stateIs(created.id, 'done_unread')
    expect((await h.userFrames(1)).map((f) => [f.message.content, f.priority])).toEqual([['first', 'next'], ['second', 'later']])
  })

  it('reports Claude exiting during start-up as one line plus the stderr tail', async () => {
    const h = await setup(['startup-crash.json'])
    const created = await h.manager.create(h.request({ prompt: 'hi' }))
    const failed = await h.stateIs(created.id, 'error')
    expect(failed.error).toBe('Claude exited during start-up (code 1): first line\nlast line')
  })

  it('sleeps an idle session after the idle time, but not one with background tasks or an open decision', async () => {
    const h = await setup(['turn.json', 'background.json', 'decision-idle.json'])
    const idle = await h.manager.create(h.request({ prompt: 'a' }))
    await h.stateIs(idle.id, 'done_unread')
    const bg = await h.manager.create(h.request({ prompt: 'b' }))
    await waitFor(() => h.manager.get(bg.id)?.state === 'done_unread' && h.manager.get(bg.id)?.liveTasks.length === 1, 'background session idle')
    const dec = await h.manager.create(h.request({ prompt: 'c' }))
    await waitFor(() => h.events.some((e) => e.type === 'session.event' && e.sessionId === dec.id
      && e.envelope.event.type === 'state' && e.envelope.event.state === 'idle'), 'decision session idle')
    expect(h.manager.get(dec.id)?.state).toBe('needs_you')

    h.manager.markViewed(idle.id)
    await h.manager.tick(Date.now() + 29 * MINUTE)
    expect(h.manager.get(idle.id)?.state).toBe('idle')

    await h.manager.tick(Date.now() + 31 * MINUTE)
    expect(h.manager.get(idle.id)).toMatchObject({ state: 'asleep' })
    expect(h.manager.get(idle.id)?.error).toBeUndefined()
    expect(h.manager.get(bg.id)?.state).toBe('done_unread')
    expect(h.manager.get(dec.id)?.state).toBe('needs_you')
    expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
  })

  it('repairs a session Sennit crashed out of, before anyone sees it', async () => {
    const h = await setup([])
    const id = randomUUID()
    await writeLog(h, [
      ready,
      { type: 'state', state: 'running' },
      { type: 'user.message', id: 'm1', text: 'and then', mode: 'next' },
      decisionOpen(id, 'd1'),
    ], id)

    await h.manager.load()
    expect(h.manager.get(id)?.interruptedByShutdown).toBe(true)
    const events = (await h.manager.events(id)).map((e) => e.event)
    expect(events.filter((e) => e.type === 'session.exited')).toHaveLength(1)
    expect(events).toContainEqual({ type: 'decision.closed', id: 'd1', how: 'withdrawn' })
    expect(events).toContainEqual({ type: 'user.queue', id: 'm1', queue: 'cancelled' })
    expect(h.events).toEqual([]) // repaired before it was visible: nothing to broadcast

    const h2 = await setup([], { home: h.home })
    await h2.manager.load()
    expect(await h2.manager.events(id)).toHaveLength(events.length)
    expect(h2.manager.get(id)?.interruptedByShutdown).toBe(true)
  })

  it('leaves alone at load a session whose log ends with its exit', async () => {
    const h = await setup([])
    const id = await writeLog(h, [ready, { type: 'state', state: 'running' }, { type: 'session.exited', code: 0, reason: 'closed' }])
    await h.manager.load()
    expect((await h.manager.events(id)).map((e) => e.event.type)).toEqual(['session.ready', 'state', 'session.exited'])
    expect(h.manager.get(id)?.interruptedByShutdown).toBeUndefined()
    const reopened = await SessionLog.open(h.db, h.home, id)
    expect(reopened.meta.wasWorking).toBeUndefined()
    await reopened.close()
  })

  it('still loads a session it could not repair, and every other one', async () => {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const first = await setup([], { home: tmp.dir })
    const ids = [await writeLog(first, [ready]), await writeLog(first, [ready]), await writeLog(first, [ready])]
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const h = await setup([], {
      home: tmp.dir,
      repairCrash: async (log) => {
        if (log.meta.id === ids[1]) throw new Error('disk on fire')
        return false
      },
    })
    await expect(h.manager.load()).resolves.toBeUndefined()
    expect(h.manager.list().map((s) => s.id).sort()).toEqual([...ids].sort())
    expect(warn).toHaveBeenCalledWith(`Sennit could not repair session ${ids[1]} after a crash: disk on fire`)
  })

  it('counts no background tasks after a restart, though the log still lists one', async () => {
    const h = await setup(['background.json'])
    const created = await h.manager.create(h.request({ prompt: 'start the dev server' }))
    await waitFor(() => h.manager.get(created.id)?.liveTasks.length === 1, 'background task running')
    expect(h.manager.get(created.id)?.liveTasks).toEqual([{ id: 'bg1', ambient: false }])
    await h.manager.shutdown()

    const h2 = await setup([], { home: h.home })
    await h2.manager.load()
    expect(h2.manager.get(created.id)?.liveTasks).toEqual([])
    const lists = (await h2.manager.events(created.id)).filter((e) => e.event.type === 'background')
    expect(lists.at(-1)?.event).toMatchObject({ tasks: [{ id: 'bg1' }] }) // the stale list the page used to read
  })

  it('a plain interrupt leaves live tasks alone; stopTasks stops each one', async () => {
    const h = await setup(['background-two.json'])
    const created = await h.manager.create(h.request({ prompt: 'start two' }))
    await waitFor(() => h.manager.get(created.id)?.liveTasks.length === 2, 'two tasks live')
    const stops = async () => (await h.transcript(0)).filter((f) => f.request?.subtype === 'stop_task').map((f) => f.request.task_id)
    await h.manager.interrupt(created.id)
    expect(await stops()).toEqual([])
    await h.manager.interrupt(created.id, { stopTasks: true })
    expect((await stops()).sort()).toEqual(['bg1', 'bg2'])
  })

  it('stopTasks still stops every live task when the interrupt itself fails', async () => {
    const h = await setup(['background-two.json'])
    const created = await h.manager.create(h.request({ prompt: 'start two' }))
    await waitFor(() => h.manager.get(created.id)?.liveTasks.length === 2, 'two tasks live')
    const conn = (h.manager as unknown as { must(id: string): { conn: { interrupt(): Promise<void> } } }).must(created.id).conn
    vi.spyOn(conn, 'interrupt').mockRejectedValue(new Error('Claude did not answer the interrupt'))
    await expect(h.manager.interrupt(created.id, { stopTasks: true })).rejects.toThrow('did not answer')
    const stops = await waitFor(async () => {
      const ids = (await h.transcript(0)).filter((f) => f.request?.subtype === 'stop_task').map((f) => f.request.task_id)
      return ids.length === 2 && ids
    }, 'both stop_task frames')
    expect([...stops].sort()).toEqual(['bg1', 'bg2'])
  })

  it('clearFinishedTasks logs a tasks.cleared event', async () => {
    const h = await setup(['background.json'])
    const created = await h.manager.create(h.request({ prompt: 'start' }))
    await waitFor(() => h.manager.get(created.id)?.liveTasks.length === 1, 'task live')
    h.manager.clearFinishedTasks(created.id)
    expect((await h.manager.events(created.id)).at(-1)?.event).toEqual({ type: 'tasks.cleared', live: ['bg1'] })
  })

  it('an ambient watcher is live and marked, and still keeps the session awake', async () => {
    const h = await setup(['background-ambient.json'])
    const created = await h.manager.create(h.request({ prompt: 'watch' }))
    await waitFor(() => h.manager.get(created.id)?.state === 'done_unread' && h.manager.get(created.id)?.liveTasks.length === 1, 'watcher live')
    expect(h.manager.get(created.id)?.liveTasks).toEqual([{ id: 'w1', ambient: true }])
    await h.manager.tick(Date.now() + 31 * MINUTE)
    expect(h.manager.get(created.id)?.state).not.toBe('asleep')
  })

  it('keeps a finished turn unread through sleep and restart until viewed', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'a' }))
    await h.stateIs(created.id, 'done_unread')
    await h.manager.tick(Date.now() + 31 * MINUTE)
    expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
    expect(h.manager.get(created.id)?.state).toBe('done_unread') // asleep, but the turn is still unread
    await h.manager.shutdown()

    const h2 = await setup(['turn.json'], { home: h.home })
    await h2.manager.load()
    expect(h2.manager.get(created.id)?.state).toBe('done_unread')
    h2.manager.markViewed(created.id)
    expect(h2.manager.get(created.id)?.state).toBe('asleep')
    await h2.manager.shutdown()

    const h3 = await setup(['turn.json'], { home: h.home })
    await h3.manager.load()
    expect(h3.manager.get(created.id)?.state).toBe('asleep')
  })

  it('does not sleep a session with a start in flight or queued messages', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request())
    const id = h.manager.send(created.id, 'hello', 'next')
    await h.manager.tick(Date.now() + 31 * MINUTE)
    expect(h.manager.get(created.id)?.state).toBe('starting')
    await h.stateIs(created.id, 'done_unread')
    expect((await h.userFrames(0)).map((f) => f.uuid)).toEqual([id])
  })

  it('cancels, visibly, a prompt still queued when Sennit shuts down during start-up', async () => {
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'never sent' }))
    expect(h.manager.workingCount()).toBe(1) // starting counts, so quitting asks first
    await h.manager.shutdown()
    expect((await h.userFrames(0))).toEqual([])

    const h2 = await setup(['turn.json'], { home: h.home })
    await h2.manager.load()
    expect(h2.manager.get(created.id)).toMatchObject({ state: 'asleep', interruptedByShutdown: true })
    const log = (await h2.manager.events(created.id)).map((e) => e.event)
    const prompt = log.find((e) => e.type === 'user.message')
    expect(prompt).toMatchObject({ text: 'never sent' })
    expect(log).toContainEqual({ type: 'user.queue', id: (prompt as { id: string }).id, queue: 'cancelled' })
  })

  it('cancels, visibly, messages queued behind a refused start when Sennit shuts down', async () => {
    const h = await setup(['refuse-no-block.json'])
    const created = await h.manager.create(h.request({ prompt: 'first' }))
    await h.stateIs(created.id, 'error')
    expect(h.manager.workingCount()).toBe(1) // the queued prompt counts
    await h.manager.shutdown()

    const h2 = await setup(['turn.json'], { home: h.home })
    await h2.manager.load()
    expect(h2.manager.get(created.id)).toMatchObject({ state: 'asleep', interruptedByShutdown: true })
    const log = (await h2.manager.events(created.id)).map((e) => e.event)
    const first = log.find((e) => e.type === 'user.message') as { id: string }
    expect(log).toContainEqual({ type: 'user.queue', id: first.id, queue: 'cancelled' })

    h2.manager.send(created.id, 'second', 'next')
    await h2.stateIs(created.id, 'done_unread')
    expect((await h2.userFrames(0)).map((f) => f.message.content)).toEqual(['second'])
  })

  describe('R11 extension: messages Claude had but never started', () => {
    const queueEvents = (log: EventEnvelope[], id: string) =>
      log.map((e) => e.event).flatMap((e) => (e.type === 'user.queue' && e.id === id ? [e.queue] : []))

    it('a crash cancels, visibly, a message delivered to Claude but not started; the started one is left alone', async () => {
      const h = await setup(['crash-midturn.json', 'turn.json'])
      const created = await h.manager.create(h.request({ prompt: 'build it' }))
      await waitFor(() => h.inbox.list()[0], 'decision')
      const first = (await h.manager.events(created.id)).find((e) => e.event.type === 'user.message')!.event as { id: string }
      const second = h.manager.send(created.id, 'and then this', 'later')
      await waitFor(async () => (await h.userFrames(0)).some((f) => f.uuid === second), 'second delivered')
      await h.manager.interrupt(created.id) // the fake crashes after the interrupt
      await h.stateIs(created.id, 'error')
      const log = await h.manager.events(created.id)
      expect(queueEvents(log, second).at(-1)).toBe('cancelled')
      expect(queueEvents(log, first.id)).not.toContain('cancelled')
      expect(h.events).toContainEqual(expect.objectContaining({
        type: 'session.event', sessionId: created.id, envelope: expect.objectContaining({ event: { type: 'user.queue', id: second, queue: 'cancelled' } }),
      }))
    })

    it('a shutdown cancels, visibly, a message delivered to Claude but not started', async () => {
      const h = await setup(['busy.json'])
      const created = await h.manager.create(h.request({ prompt: 'a' }))
      await h.stateIs(created.id, 'working')
      const second = h.manager.send(created.id, 'b', 'next')
      await waitFor(async () => (await h.userFrames(0)).some((f) => f.uuid === second), 'second delivered')
      await h.manager.shutdown()

      const h2 = await setup(['turn.json'], { home: h.home })
      await h2.manager.load()
      const log = await h2.manager.events(created.id)
      expect(queueEvents(log, second)).toContain('cancelled')
      const first = log.find((e) => e.event.type === 'user.message')!.event as { id: string }
      expect(queueEvents(log, first.id)).not.toContain('cancelled')
    })

    it('a message that started is not cancelled when the session goes to sleep', async () => {
      const h = await setup(['turn.json'])
      const created = await h.manager.create(h.request({ prompt: 'a' }))
      await h.stateIs(created.id, 'done_unread')
      await h.manager.tick(Date.now() + 31 * MINUTE)
      expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
      const log = await h.manager.events(created.id)
      expect(log.some((e) => e.event.type === 'user.queue' && (e.event as { queue: string }).queue === 'cancelled')).toBe(false)
    })
  })

  it('counts working and needs_you sessions as working', async () => {
    const h = await setup(['busy.json', 'crash-midturn.json', 'turn.json'])
    const busy = await h.manager.create(h.request({ prompt: 'a' }))
    await h.stateIs(busy.id, 'working')
    const asking = await h.manager.create(h.request({ prompt: 'b' }))
    await h.stateIs(asking.id, 'needs_you')
    const done = await h.manager.create(h.request({ prompt: 'c' }))
    await h.stateIs(done.id, 'done_unread')
    expect(h.manager.workingCount()).toBe(2)
  })

  it('reads gate settings on every callback, so changes apply to a running session', async () => {
    const h = await setup(['gate-live.json'])
    const created = await h.manager.create(h.request())
    await h.stateIs(created.id, 'idle')
    // Started under the starter rule (ask on git push); now this project allows it.
    h.settings.gates.projects[h.project.id] = [{ id: 'p1', tool: 'shell', pattern: 'git push', action: 'allow' }]
    h.manager.send(created.id, 'push it', 'next')
    const decision = await waitFor(() => h.inbox.list()[0], 'decision')
    expect(decision.kind).toBe('permission')
    const reply = (await h.transcript(0)).find((f) => f.type === 'control_response' && f.response?.request_id === 'fake-req-1')
    expect(reply.response.response).toEqual({})
  })

  it('answers a decision through the inbox', async () => {
    const h = await setup(['gate-live.json'])
    const created = await h.manager.create(h.request({ prompt: 'push it' }))
    const decision = await waitFor(() => h.inbox.list()[0], 'decision')
    expect(decision).toMatchObject({ kind: 'gate', sessionId: created.id })
    h.inbox.answer(decision.id, { kind: 'deny', message: 'not today' })
    await waitFor(() => h.manager.get(created.id)?.openDecisions === 0, 'decision closed')
    expect(h.events).toContainEqual({ type: 'decision.closed', id: decision.id })
    const reply = await waitFor(async () => (await h.transcript(0)).find((f) => f.type === 'control_response' && f.response?.request_id === 'fake-req-2'), 'answer')
    // Claude is told the user denied it, then given the note; the log keeps the note as written.
    expect(reply.response.response).toMatchObject({ behavior: 'deny', message: 'The user denied this in Sennit, with this note:\n\nnot today' })
    const closed = (await h.manager.events(created.id)).find((e) => e.event.type === 'decision.closed')
    expect(closed?.event).toMatchObject({ outcome: { kind: 'deny', message: 'not today' } })
  })

  it('removes a session: stops Claude, withdraws its decisions and deletes its folder', async () => {
    const h = await setup(['crash-midturn.json'])
    const created = await h.manager.create(h.request({ prompt: 'build it' }))
    const decision = await waitFor(() => h.inbox.list()[0], 'decision')

    await h.manager.remove(created.id)
    expect(h.manager.get(created.id)).toBeUndefined()
    expect(h.manager.list()).toEqual([])
    expect(h.inbox.list()).toEqual([])
    expect(h.events).toContainEqual({ type: 'decision.closed', id: decision.id })
    expect(h.events.at(-1)).toEqual({ type: 'session.removed', sessionId: created.id })
    await expect(fs.stat(sessionDir(h.home, created.id))).rejects.toThrow()
    expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
  })

  it('stops a Claude that is still starting when Sennit shuts down', async () => {
    const h = await setup(['turn.json'])
    await h.manager.create(h.request())
    await h.manager.shutdown()
    expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
  })

  it('shows a log write failure as an error and keeps the session usable', async () => {
    const onErrors: Array<(err: Error, source: 'events' | 'raw') => void> = []
    const create = SessionLog.create.bind(SessionLog)
    vi.spyOn(SessionLog, 'create').mockImplementation((db, home, meta, opts) => {
      if (opts?.onError) onErrors.push(opts.onError)
      return create(db, home, meta, opts)
    })
    const h = await setup(['turn.json'])
    const created = await h.manager.create(h.request({ prompt: 'one' }))
    await h.stateIs(created.id, 'done_unread')

    // The raw debug log failing is a warning in the conversation (once), not a session error.
    onErrors[0](new Error('EPERM: operation not permitted'), 'raw')
    onErrors[0](new Error('EPERM: operation not permitted'), 'raw')
    expect(h.manager.get(created.id)?.state).toBe('done_unread')
    const warnings = (await h.manager.events(created.id)).filter((e) => e.event.type === 'notice')
    expect(warnings.map((e) => e.event)).toEqual([
      { type: 'notice', level: 'warning', text: "Sennit could not write this session's debug log: EPERM: operation not permitted" },
    ])

    // The event log's stream reports a failed write.
    onErrors[0](new Error('ENOSPC: no space left on device'), 'events')
    const failed = h.manager.get(created.id)!
    expect(failed).toMatchObject({ state: 'error', error: "Sennit could not write this session's log: ENOSPC: no space left on device" })
    expect(h.events.at(-1)).toEqual({ type: 'session.updated', session: failed })

    // Appends now throw; the message still reaches the tabs and Claude, and the error stays visible.
    const seqs = h.events.flatMap((e) => (e.type === 'session.event' && e.sessionId === created.id ? [e.envelope.seq] : []))
    vi.spyOn(SessionLog.prototype, 'append').mockImplementation(() => { throw new Error('session log is closed') })
    const id = h.manager.send(created.id, 'two', 'next')
    expect(h.manager.get(created.id)?.error).toBe("Sennit could not write this session's log: session log is closed")
    const sent = h.events.find((e) => e.type === 'session.event' && e.envelope.event.type === 'user.message' && e.envelope.event.id === id)
    expect(sent).toMatchObject({ sessionId: created.id, envelope: { seq: Math.max(...seqs) + 1 } })
    await waitFor(async () => (await h.userFrames(0)).some((f) => f.uuid === id), 'message written to Claude')

    // Once the log works again, the next send clears the error.
    vi.mocked(SessionLog.prototype.append).mockRestore()
    h.manager.send(created.id, 'three', 'next')
    expect(h.manager.get(created.id)?.error).toBeUndefined()
    expect(h.manager.get(created.id)?.state).toBe('idle') // sending also marks the finished turn read
  })
  describe('changeSettings', () => {
    type H = Awaited<ReturnType<typeof setup>>
    const changes = async (h: H, id: string) => (await h.manager.events(id)).flatMap((e) => (e.event.type === 'settings.changed' ? [e.event] : []))
    /** The control requests of these subtypes that a Claude received, in order. */
    const requests = async (h: H, n: number, ...subtypes: string[]) =>
      (await h.transcript(n)).filter((f) => f.type === 'control_request' && subtypes.includes(f.request?.subtype)).map((f) => f.request)
    const SETTINGS_REQUESTS = ['set_model', 'apply_flag_settings', 'set_permission_mode']
    const argAfter = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]

    it("changes an idle session's model live, keeps the alias, and records the change", async () => {
      const h = await setup([await scenario([], { controlReplies: { set_model: { model: 'claude-sonnet-5-5' } } })])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      const after = await h.manager.changeSettings(created.id, { model: 'sonnet' })
      expect(await requests(h, 0, ...SETTINGS_REQUESTS)).toEqual([{ subtype: 'set_model', model: 'sonnet' }])
      expect(after.model).toBe('sonnet')
      expect(h.manager.get(created.id)?.model).toBe('sonnet')
      expect(h.events.at(-1)).toMatchObject({ type: 'session.updated', session: { id: created.id, model: 'sonnet' } })
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'model', value: 'sonnet' }])
    })

    it('a sleeping session saves the change and wakes with it', async () => {
      const h = await setup(['turn.json'])
      const created = await h.manager.create(h.request({ effort: 'low', prompt: 'a' }))
      await h.stateIs(created.id, 'done_unread')
      await h.manager.tick(Date.now() + 31 * MINUTE)
      h.manager.markViewed(created.id)
      expect(h.manager.get(created.id)?.state).toBe('asleep')

      const after = await h.manager.changeSettings(created.id, { permissionMode: 'acceptEdits', effort: 'high' })
      expect(after).toMatchObject({ state: 'asleep', permissionMode: 'acceptEdits', effort: 'high' })
      expect(h.launches).toHaveLength(1)
      expect(await changes(h, created.id)).toEqual([
        { type: 'settings.changed', by: 'you', setting: 'effort', value: 'high' },
        { type: 'settings.changed', by: 'you', setting: 'permissionMode', value: 'acceptEdits' },
      ])

      h.manager.send(created.id, 'b', 'next')
      await h.stateIs(created.id, 'done_unread')
      const argv: string[] = (await h.transcript(1))[0].argv
      expect(argAfter(argv, '--permission-mode')).toBe('acceptEdits')
      expect(argAfter(argv, '--effort')).toBe('high')
      expect(await requests(h, 0, ...SETTINGS_REQUESTS)).toEqual([])
      expect(await requests(h, 1, ...SETTINGS_REQUESTS)).toEqual([])
    })

    it('resets effort when the cache says the new model lacks it', async () => {
      const h = await setup([await scenario([], {}, [{ value: 'haiku', displayName: 'Haiku', supportedEffortLevels: ['low'] }])])
      const created = await h.manager.create(h.request({ model: 'opus', effort: 'high' }))
      await h.stateIs(created.id, 'idle')
      await waitFor(() => h.settings.cache.models?.length, 'models cached')
      const after = await h.manager.changeSettings(created.id, { model: 'haiku' })
      expect(await requests(h, 0, ...SETTINGS_REQUESTS)).toEqual([
        { subtype: 'set_model', model: 'haiku' },
        { subtype: 'apply_flag_settings', settings: { effortLevel: null } },
      ])
      expect(after.model).toBe('haiku')
      expect(after.effort).toBeUndefined()
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'model', value: 'haiku', effortReset: true }])
    })

    it("keeps effort when the new model's levels are unknown", async () => {
      const h = await setup([await scenario([])])
      const created = await h.manager.create(h.request({ model: 'opus', effort: 'high' }))
      await h.stateIs(created.id, 'idle')
      const after = await h.manager.changeSettings(created.id, { model: 'haiku' })
      expect(await requests(h, 0, ...SETTINGS_REQUESTS)).toEqual([{ subtype: 'set_model', model: 'haiku' }])
      expect(after.effort).toBe('high')
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'model', value: 'haiku' }])
    })

    it('a refused mode change saves nothing and names the setting', async () => {
      const h = await setup([await scenario([], { controlReplies: { 'set_permission_mode!error': 'Cannot set permission mode' } })])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      const err = await h.manager.changeSettings(created.id, { model: 'opus', permissionMode: 'plan' }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(SettingsRefused)
      expect(err).toMatchObject({ setting: 'permissionMode', message: 'Claude refused the permission mode change: Cannot set permission mode' })
      expect(h.manager.get(created.id)).toMatchObject({ model: 'opus', permissionMode: 'default' })
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'model', value: 'opus' }])
    })

    it('counts a settings change as activity, so the session does not fall asleep right after it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const h = await setup([await scenario([])])
        const created = await h.manager.create(h.request())
        await h.stateIs(created.id, 'idle')
        h.manager.markViewed(created.id)
        vi.setSystemTime(Date.now() + 29 * MINUTE)
        await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
        await h.manager.tick(Date.now() + 29 * MINUTE) // 58 minutes after the start, 29 after the change
        expect(h.manager.get(created.id)?.state).toBe('idle')
        await h.manager.tick(Date.now() + 31 * MINUTE)
        expect(h.manager.get(created.id)?.state).toBe('asleep')
      } finally {
        vi.useRealTimers()
      }
    })

    it('follows the mode a later system/init reports when nothing is in flight', async () => {
      const init = (permissionMode: string) => ({ emit: { type: 'system', subtype: 'init', model: 'fake-model', cwd: '.', permissionMode } })
      const h = await setup([await scenario([init('acceptEdits'), init('acceptEdits')])])
      const created = await h.manager.create(h.request())
      await waitFor(async () => (await h.manager.events(created.id)).filter((e) => e.event.type === 'session.info').length === 3, 'the launch init and both later ones')
      expect(h.manager.get(created.id)?.permissionMode).toBe('acceptEdits')
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'claude', setting: 'permissionMode', value: 'acceptEdits' }])
    })

    it("follows Claude's own mode report", async () => {
      const status = (permissionMode: string) => ({ emit: { type: 'system', subtype: 'status', permissionMode } })
      const h = await setup([await scenario([status('acceptEdits'), status('acceptEdits'), status('bypassPermissions'), status('nonsense')])])
      const created = await h.manager.create(h.request())
      await waitFor(async () => (await h.manager.events(created.id)).filter((e) => e.event.type === 'mode').length === 4, 'four mode reports')
      expect(h.manager.get(created.id)?.permissionMode).toBe('acceptEdits')
      expect(h.events).toContainEqual(expect.objectContaining({ type: 'session.updated', session: expect.objectContaining({ id: created.id, permissionMode: 'acceptEdits' }) }))
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'claude', setting: 'permissionMode', value: 'acceptEdits' }])
    })

    it('ignores a mode report that arrives before its own change is answered', async () => {
      const h = await setup([await scenario([], { controlEmits: { set_permission_mode: [{ type: 'system', subtype: 'status', permissionMode: 'plan' }] } })])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      const after = await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      expect(after.permissionMode).toBe('plan')
      const log = (await h.manager.events(created.id)).map((e) => e.event)
      expect(log).toContainEqual({ type: 'mode', permissionMode: 'plan' }) // the report did arrive
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'permissionMode', value: 'plan' }])
    })

    it('a change made during launch is sent once Claude is ready', async () => {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const h = await setup([await scenario([])], { beforeLaunch: () => held })
      const created = await h.manager.create(h.request())
      await waitFor(() => h.launchedFor.length === 1, 'the launch to read its flags')
      const during = await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      expect(during).toMatchObject({ state: 'starting', permissionMode: 'plan' })
      release()

      // Claude's first system/init still reports the launch mode; it is in the log once handled.
      await waitFor(async () => (await h.manager.events(created.id)).some((e) => e.event.type === 'session.info'), 'system/init')
      const frames = await waitFor(async () => {
        const t = await h.transcript(0)
        return t.some((f) => f.request?.subtype === 'set_permission_mode') && t
      }, 'set_permission_mode')
      expect(argAfter(frames[0].argv, '--permission-mode')).toBe('default')
      const initAt = frames.findIndex((f) => f.request?.subtype === 'initialize')
      const modeAt = frames.findIndex((f) => f.request?.subtype === 'set_permission_mode')
      expect(modeAt).toBeGreaterThan(initAt)
      expect(frames[modeAt].request).toEqual({ subtype: 'set_permission_mode', mode: 'plan' })
      expect(h.manager.get(created.id)?.permissionMode).toBe('plan')
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'permissionMode', value: 'plan' }])
    })

    it('sends the changes made during launch before a message sent during launch', async () => {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const h = await setup([await scenario([])], { beforeLaunch: () => held })
      const created = await h.manager.create(h.request())
      await waitFor(() => h.launchedFor.length === 1, 'the launch to read its flags')
      await h.manager.changeSettings(created.id, { model: 'opus', permissionMode: 'plan' })
      const messageId = h.manager.send(created.id, 'go', 'next')
      release()
      const frames = await waitFor(async () => {
        const t = h.launches.length > 0 ? await h.transcript(0).catch(() => []) : []
        return t.some((f) => f.type === 'user') && t
      }, 'the message')
      const order = frames.flatMap((f) => (f.type === 'user' ? [f.uuid] : f.type === 'control_request' ? [f.request.subtype] : []))
      expect(order).toEqual(['initialize', 'set_model', 'set_permission_mode', messageId])
    })

    it("a system/init handled before the launch finishes doesn't undo a change made during it", async () => {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const h = await setup([await scenario([], { initBeforeReply: true })], { beforeLaunch: () => held })
      const created = await h.manager.create(h.request())
      await waitFor(() => h.launchedFor.length === 1, 'the launch to read its flags')
      await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      release()
      // Held until ready, then handled before the launch finishes: it is followed (or not) as it is logged.
      await waitFor(async () => (await h.manager.events(created.id)).some((e) => e.event.type === 'session.info'), 'system/init')
      expect(h.manager.get(created.id)?.permissionMode).toBe('plan')
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'permissionMode', value: 'plan' }])
      await waitFor(async () => h.launches.length > 0
        && (await h.transcript(0).catch(() => [])).some((f) => f.request?.subtype === 'set_permission_mode'), 'set_permission_mode')
    })

    it('a change made during launch that Claude refuses goes back to what Claude has, with a warning', async () => {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const h = await setup([await scenario([], { controlReplies: { 'set_permission_mode!error': 'Cannot set permission mode' } })], { beforeLaunch: () => held })
      const created = await h.manager.create(h.request())
      await waitFor(() => h.launchedFor.length === 1, 'the launch to read its flags')
      await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      release()
      const warning = await waitFor(async () => (await h.manager.events(created.id)).find((e) => e.event.type === 'notice')?.event, 'warning')
      expect(warning).toEqual({
        type: 'notice', level: 'warning',
        text: "Claude refused the permission mode change: Cannot set permission mode. The session keeps Claude's current settings.",
      })
      expect(h.manager.get(created.id)?.permissionMode).toBe('default')
    })

    it('two quick changes apply in order', async () => {
      const h = await setup([await scenario([])])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      // The third repeats the second: it must see the second's result and send nothing.
      const [first, , last] = await Promise.all([
        h.manager.changeSettings(created.id, { model: 'opus' }),
        h.manager.changeSettings(created.id, { model: 'sonnet' }),
        h.manager.changeSettings(created.id, { model: 'sonnet' }),
      ])
      expect((await requests(h, 0, 'set_model')).map((r) => r.model)).toEqual(['opus', 'sonnet'])
      expect(first.model).toBe('opus')
      expect(last.model).toBe('sonnet')
      expect(h.manager.get(created.id)?.model).toBe('sonnet')
      expect((await changes(h, created.id)).map((e) => e.value)).toEqual(['opus', 'sonnet'])
    })

    it('a crashed session saves the change for the next start', async () => {
      const h = await setup(['crash.json', 'turn.json'])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'error')
      const after = await h.manager.changeSettings(created.id, { model: 'opus' })
      expect(after.model).toBe('opus')
      expect(h.launches).toHaveLength(1)
      h.manager.send(created.id, 'again', 'next')
      await h.stateIs(created.id, 'done_unread')
      expect(argAfter((await h.transcript(1))[0].argv, '--model')).toBe('opus')
    })

    it('a Claude that dies while a change is out is treated like asleep: the change is saved for the next start', async () => {
      const h = await setup([await scenario([], { controlReplies: { 'set_permission_mode!exit': 1 } }), 'turn.json'])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      const after = await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      expect(after.permissionMode).toBe('plan')
      expect(await changes(h, created.id)).toEqual([{ type: 'settings.changed', by: 'you', setting: 'permissionMode', value: 'plan' }])
      await h.stateIs(created.id, 'error')
      h.manager.send(created.id, 'again', 'next')
      await h.stateIs(created.id, 'done_unread')
      expect(argAfter((await h.transcript(1))[0].argv, '--permission-mode')).toBe('plan')
    })

    it('a Claude that dies while a change made during launch is sent keeps the change, with no warning', async () => {
      let release!: () => void
      const held = new Promise<void>((r) => { release = r })
      const h = await setup([await scenario([], { controlReplies: { 'set_permission_mode!exit': 1 } }), 'turn.json'], { beforeLaunch: () => held })
      const created = await h.manager.create(h.request())
      await waitFor(() => h.launchedFor.length === 1, 'the launch to read its flags')
      await h.manager.changeSettings(created.id, { permissionMode: 'plan' })
      release()
      await h.stateIs(created.id, 'error')
      await h.manager.changeSettings(created.id, {}) // runs after the launch's requests have settled
      expect(h.manager.get(created.id)?.permissionMode).toBe('plan')
      expect((await h.manager.events(created.id)).filter((e) => e.event.type === 'notice')).toEqual([])
      h.manager.send(created.id, 'again', 'next')
      await h.stateIs(created.id, 'done_unread')
      expect(argAfter((await h.transcript(1))[0].argv, '--permission-mode')).toBe('plan')
    })

    it('rejects bypassPermissions and an empty model', async () => {
      const h = await setup([await scenario([])])
      const created = await h.manager.create(h.request())
      await h.stateIs(created.id, 'idle')
      const bypass = await h.manager.changeSettings(created.id, { permissionMode: 'bypassPermissions' } as unknown as SessionSettingsChange).catch((e: unknown) => e)
      expect(bypass).toBeInstanceOf(Error)
      expect(bypass).not.toBeInstanceOf(SettingsRefused)
      expect((bypass as Error).message).toBe('Unknown permission mode: bypassPermissions')
      await expect(h.manager.changeSettings(created.id, { model: '' })).rejects.toThrow('A session needs a model')
      await expect(h.manager.changeSettings(created.id, { effort: 5 } as unknown as SessionSettingsChange)).rejects.toThrow('Unknown effort: 5')
      expect(await requests(h, 0, ...SETTINGS_REQUESTS)).toEqual([])
      expect(await changes(h, created.id)).toEqual([])
    })
  })
})

describe('streamed drafts', () => {
  type DraftEvent = Extract<ServerEvent, { type: 'session.draft' }>
  const isDraft = (id: string) => (e: ServerEvent): e is DraftEvent => e.type === 'session.draft' && e.sessionId === id
  const isEvent = (id: string, type: NormalizedEvent['type']) => (e: ServerEvent) =>
    e.type === 'session.event' && e.sessionId === id && e.envelope.event.type === type
  const turnDone = (h: Awaited<ReturnType<typeof setup>>, id: string) => waitFor(() => h.events.some(isEvent(id, 'turn.done')), 'turn.done')

  /** Runs `stream.json` to its end and gives the broadcasts, with the index of the finished text's event. */
  async function streamed() {
    const h = await setup(['stream.json'])
    const { id } = await h.manager.create(h.request({ prompt: 'hi' }))
    await turnDone(h, id)
    return { h, id, textAt: h.events.findIndex(isEvent(id, 'assistant.text')) }
  }

  it('broadcasts the draft unlogged and clears it after the finished text', async () => {
    const { h, id, textAt } = await streamed()
    expect(textAt).toBeGreaterThan(-1)
    expect(h.events.some(isDraft(id))).toBe(true)
    expect((await h.manager.events(id)).map((e) => e.event.type as string)).not.toContain('session.draft')
    const after = h.events.slice(textAt + 1).filter(isDraft(id))
    expect(after.map((e) => e.draft)).toEqual([null])
    expect(h.manager.drafts()).toEqual({})
  })

  it('the last draft before the handover holds the whole text', async () => {
    const { h, id, textAt } = await streamed()
    const before = h.events.slice(0, textAt).filter(isDraft(id))
    expect(before.length).toBeGreaterThan(0)
    expect(before.every((e) => e.draft !== null)).toBe(true)
    expect(before.at(-1)?.draft).toEqual({ messageId: 'msg_1', index: 0, text: 'Hello world' })
  })

  it('an interrupted reply leaves no draft', async () => {
    const h = await setup(['stream-interrupt.json'])
    const { id } = await h.manager.create(h.request({ prompt: 'hi' }))
    await waitFor(() => h.events.some(isDraft(id)), 'first draft')
    await h.manager.interrupt(id)
    await turnDone(h, id)
    expect(h.manager.drafts()).toEqual({})
    const drafts = h.events.filter(isDraft(id))
    expect(drafts.at(-1)?.draft).toBeNull()
    const textAt = h.events.findIndex(isEvent(id, 'assistant.text'))
    expect(h.events.slice(0, textAt).filter(isDraft(id)).at(-1)?.draft).toEqual({ messageId: 'msg_1', index: 0, text: 'Hello ' })
  })

  it('drafts() lists current drafts', async () => {
    const h = await setup(['stream-hold.json'])
    const { id } = await h.manager.create(h.request({ prompt: 'hi' }))
    const want = { [id]: { messageId: 'msg_1', index: 0, text: 'Hello world' } }
    await waitFor(() => JSON.stringify(h.manager.drafts()) === JSON.stringify(want), 'the whole draft')
    expect(h.manager.drafts()).toEqual(want)
  })

  it('ignores a draft reported by a Claude that has exited', async () => {
    const reporters: Array<NonNullable<Parameters<typeof startClaude>[1]['onDraft']>> = []
    const h = await setup(['stream.json'], {
      start: (launch, deps) => {
        if (deps.onDraft) reporters.push(deps.onDraft)
        return startClaude(launch, deps)
      },
    })
    const { id } = await h.manager.create(h.request({ prompt: 'hi' }))
    await turnDone(h, id)
    await h.manager.tick(Date.now() + 31 * MINUTE) // asleep: that Claude is gone
    expect(pidAlive((await h.transcript(0))[0].pid)).toBe(false)
    const before = h.events.filter(isDraft(id)).length
    reporters[0]({ messageId: 'msg_late', index: 0, text: 'late' })
    expect(h.events.filter(isDraft(id)).length).toBe(before)
    expect(h.manager.drafts()).toEqual({})
  })

  it('exit clears the draft', async () => {
    const h = await setup(['stream-hold.json'])
    const { id } = await h.manager.create(h.request({ prompt: 'hi' }))
    await waitFor(() => h.manager.drafts()[id]?.text === 'Hello world', 'the whole draft')
    await h.manager.shutdown()
    await waitFor(() => h.events.filter(isDraft(id)).at(-1)?.draft === null, 'the draft cleared')
    expect(h.manager.drafts()).toEqual({})
  })
})
