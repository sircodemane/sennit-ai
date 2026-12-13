import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { Decision, EventEnvelope, ProjectInfo, ServerEvent, SessionSummary } from '../shared/types.ts'
import { createSennit } from '../server/app.ts'
import type { Sennit } from '../server/app.ts'
import { fakeLaunch, readTranscript, tmpHome } from './helpers.ts'
import { SseReader } from './http-harness.ts'
import { waitFor } from './wait.ts'

const run = promisify(execFile)
const TOKEN = 'e2e-token'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

describe('end to end', () => {
  it('runs a gated turn, quits, and restarts with the history intact', async () => {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const projectDir = path.join(tmp.dir, 'project')
    await fs.mkdir(projectDir)
    await run('git', ['init', '-q'], { cwd: projectDir })

    const transcripts: string[] = []
    const launch = async () => {
      const fake = fakeLaunch('e2e.json')
      transcripts.push(fake.transcript)
      cleanups.push(() => fs.rm(fake.transcript, { force: true }))
      return fake
    }

    async function start() {
      let resolveQuit!: () => void
      const quit = new Promise<void>((r) => { resolveQuit = r })
      const sennit: Sennit = await createSennit({
        home: tmp.dir,
        port: 0,
        token: TOKEN,
        staticDir: null,
        claudeCommand: launch,
        resolveClaude: async () => ({ command: 'fake-claude', version: '2.1.337' }),
        onQuit: () => { void sennit.shutdown().then(resolveQuit) },
      })
      cleanups.push(() => sennit.shutdown())
      /** One API call; `T` is the shape of the JSON reply. */
      const api = async <T = unknown>(method: string, route: string, body?: unknown): Promise<{ status: number; body: T }> => {
        const res = await fetch(`http://127.0.0.1:${sennit.port}${route}`, {
          method,
          headers: { 'x-sennit-token': TOKEN, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: res.status, body: (await res.json()) as T }
      }
      return { sennit, quit, api }
    }

    // First instance: project, session with a prompt, gate, answer, turn done.
    const first = await start()
    const added = await first.api<ProjectInfo>('POST', '/api/projects', { path: projectDir })
    expect(added.status).toBe(200)

    const opened = await SseReader.open(`http://127.0.0.1:${first.sennit.port}`, { token: TOKEN })
    expect(opened.status).toBe(200)
    const reader = opened.reader
    cleanups.push(async () => reader.close())

    const created = await first.api<SessionSummary>('POST', '/api/sessions', {
      projectId: added.body.id,
      cwd: projectDir,
      model: 'haiku',
      permissionMode: 'default',
      prompt: 'push it',
    })
    expect(created.status).toBe(200)
    const sessionId: string = created.body.id

    const gate = await reader.next(
      (e): e is Extract<ServerEvent, { type: 'decision.opened' }> => e.type === 'decision.opened' && e.decision.kind === 'gate',
      'a gate decision',
    )
    const decision: Decision = gate.decision
    expect(decision.sessionId).toBe(sessionId)
    expect(decision.toolName).toBe('Bash')
    expect(decision.input).toMatchObject({ command: 'git push' })

    const answered = await first.api('POST', `/api/decisions/${decision.id}/answer`, { kind: 'allow' })
    expect(answered.status).toBe(200)

    await reader.next(
      (e) => e.type === 'session.event' && e.sessionId === sessionId && e.envelope.event.type === 'turn.done',
      'turn.done',
    )

    // The user reads the finished turn. An unread one would restart as done_unread, which outranks asleep.
    expect((await first.api('POST', `/api/sessions/${sessionId}/viewed`, {})).status).toBe(200)

    const pids: number[] = []
    for (const t of transcripts) {
      const pid = (await readTranscript(t))[0]?.pid
      if (typeof pid === 'number') pids.push(pid)
    }
    expect(pids.length).toBeGreaterThan(0)

    // Quit with confirmation: the server replies, then shuts down.
    const quit = await first.api('POST', '/api/quit', { confirm: true })
    expect(quit.status).toBe(200)
    await first.quit
    await waitFor(() => pids.every((p) => !alive(p)), 'the fake Claude process to exit')

    // Second instance on the same home: the session is asleep and its history is whole.
    const second = await start()
    // There is no GET /api/sessions route: the session list arrives in the snapshot that opens the event stream.
    const stream = await SseReader.open(`http://127.0.0.1:${second.sennit.port}`, { token: TOKEN })
    expect(stream.status).toBe(200)
    cleanups.push(async () => stream.reader.close())
    const snapshot = await stream.reader.next((e): e is Extract<ServerEvent, { type: 'snapshot' }> => e.type === 'snapshot', 'the snapshot')
    const summary = (snapshot.snapshot.sessions as SessionSummary[]).find((s) => s.id === sessionId)
    expect(summary?.state).toBe('asleep')

    const history = await second.api<EventEnvelope[]>('GET', `/api/sessions/${sessionId}/events`)
    expect(history.status).toBe(200)
    const events = history.body.map((e) => e.event)
    const types = events.map((e) => e.type)
    for (const t of ['user.message', 'decision.open', 'decision.closed', 'assistant.text', 'turn.done']) expect(types).toContain(t)
    expect(types.indexOf('user.message')).toBeLessThan(types.indexOf('decision.open'))
    expect(types.indexOf('decision.open')).toBeLessThan(types.indexOf('decision.closed'))
    expect(types.indexOf('decision.closed')).toBeLessThan(types.indexOf('turn.done'))
    expect(events.find((e) => e.type === 'assistant.text')?.text).toBe('pushed')

    await second.sennit.shutdown()
    await waitFor(() => pids.every((p) => !alive(p)), 'no child processes left')
  }, 30_000)
})
