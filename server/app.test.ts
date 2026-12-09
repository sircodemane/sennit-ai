import os from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ServerEvent, Snapshot } from '../shared/types.ts'
import { tmpHome } from '../test/helpers.ts'
import { writeLegacyHome } from '../test/legacy-fixture.ts'
import { createSennit } from './app.ts'
import { dbFile, openDb } from './db/db.ts'
import { openStore } from './db/migrations.ts'
import { loadSettings } from './store/settings.ts'
import type { ResolvedClaude } from './claude/binary.ts'

const TOKEN = 'app-test-token'
const FAKE: ResolvedClaude = { command: 'fake-claude', version: '2.1.337' }

let home: string
let cleanup: () => Promise<void>
const running: { shutdown(): Promise<void> }[] = []

beforeEach(async () => {
  const tmp = await tmpHome()
  home = tmp.dir
  cleanup = tmp.cleanup
})
afterEach(async () => {
  for (const s of running.splice(0)) await s.shutdown()
  await cleanup()
})

async function start(extra: Partial<Parameters<typeof createSennit>[0]> = {}) {
  const sennit = await createSennit({ home, port: 0, token: TOKEN, staticDir: null, resolveClaude: async () => FAKE, ...extra })
  running.push(sennit)
  return sennit
}

async function post(port: number, route: string, body: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sennit-token': TOKEN },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as any }
}

async function get(port: number, route: string) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { headers: { 'x-sennit-token': TOKEN } })
  expect(res.status).toBe(200)
  return (await res.json()) as unknown
}

/** The snapshot an event stream opens with. */
async function snapshot(port: number): Promise<Snapshot> {
  const abort = new AbortController()
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { 'x-sennit-token': TOKEN }, signal: abort.signal })
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for await (const chunk of res.body!) {
      buf += decoder.decode(chunk, { stream: true })
      const line = buf.split('\n').find((l) => l.startsWith('data: '))
      if (line && buf.includes('\n\n', buf.indexOf(line))) {
        const e = JSON.parse(line.slice(6)) as ServerEvent
        if (e.type === 'snapshot') return e.snapshot
      }
    }
  } finally {
    abort.abort()
  }
  throw new Error('no snapshot')
}

const waitFor = async <T>(get: () => T | undefined, what: string): Promise<T> => {
  const deadline = Date.now() + 5_000
  for (;;) {
    const v = get()
    if (v !== undefined) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('createSennit', () => {
  it('listens on 127.0.0.1 and gives the page link with the token', async () => {
    const sennit = await start()
    expect(sennit.port).toBeGreaterThan(0)
    expect(sennit.url).toBe(`http://127.0.0.1:${sennit.port}/?t=${TOKEN}`)
  })

  it('serves a snapshot with the settings and the health computed at start', async () => {
    const sennit = await start()
    const snap = await snapshot(sennit.port)
    expect(snap.health.claude).toMatchObject({ status: 'ok', path: 'fake-claude', version: '2.1.337' })
    expect(snap.health.store).toEqual({ path: home, writable: true })
    expect(snap.settings.sleepAfterMinutes).toBe(30)
    expect(snap.sessions).toEqual([])
    expect(snap.features).toEqual([])
    expect(snap.homeDir).toBe(os.homedir())
  })

  it('runs beforeLoad with the listening port; if it rejects, closes the server and rejects the same way', async () => {
    let seenPort = 0
    const refused = new Error('another Sennit is running')
    const p = createSennit({
      home, port: 0, token: TOKEN, staticDir: null, resolveClaude: async () => FAKE,
      beforeLoad: async (port) => {
        seenPort = port
        const res = await fetch(`http://127.0.0.1:${port}/api/events`) // no token: refused, but answered
        expect(res.status).toBe(401)
        throw refused
      },
    })
    await expect(p).rejects.toBe(refused)
    expect(seenPort).toBeGreaterThan(0)
    await expect(fetch(`http://127.0.0.1:${seenPort}/`)).rejects.toThrow()
  })

  it('loads stored sessions', async () => {
    const projectDir = path.join(home, 'project')
    await fs.mkdir(projectDir)
    const first = await start()
    const project = await post(first.port, '/api/projects', { path: projectDir })
    const created = await post(first.port, '/api/sessions', {
      projectId: project.body.id, cwd: projectDir, model: 'm', permissionMode: 'default',
    })
    expect(created.status).toBe(200)
    await first.shutdown()

    const second = await start()
    expect(second.manager.list().map((s) => s.id)).toEqual([created.body.id])
  })

  it('saves settings posted to /api/settings and uses them from then on', async () => {
    const sennit = await start()
    const settings = (await snapshot(sennit.port)).settings
    const changed = { ...settings, sleepAfterMinutes: 5 }
    expect((await post(sennit.port, '/api/settings', changed)).status).toBe(200)
    const db = openDb(dbFile(home))
    try {
      expect(loadSettings(db).sleepAfterMinutes).toBe(5)
    } finally {
      db.close()
    }
    expect((await snapshot(sennit.port)).settings.sleepAfterMinutes).toBe(5)
  })

  it('refreshes health on /api/health/refresh', async () => {
    let version = '2.1.337'
    const sennit = await start({ resolveClaude: async () => ({ command: 'fake-claude', version }) })
    version = '1.0.0'
    const r = await post(sennit.port, '/api/health/refresh', {})
    expect(r.body.claude.status).toBe('too_old')
    expect((await snapshot(sennit.port)).health.claude.status).toBe('too_old')
  })

  it('writes sennit.db and no settings.json', async () => {
    const sennit = await start()
    const settings = (await snapshot(sennit.port)).settings
    expect((await post(sennit.port, '/api/settings', { ...settings, sleepAfterMinutes: 6 })).status).toBe(200)
    await expect(fs.stat(dbFile(home))).resolves.toBeDefined()
    await expect(fs.stat(path.join(home, 'settings.json'))).rejects.toThrow()
  })

  it('rejects stored settings that are not valid', async () => {
    const db = openStore(home)
    db.prepare('INSERT INTO settings (id, doc) VALUES (1, ?)').run(JSON.stringify({ sleepAfterMinutes: -1 }))
    db.close()
    await expect(start()).rejects.toThrow(`The settings stored in ${dbFile(home)} are not valid: sleepAfterMinutes must be a positive number`)
  })

  it('createSennit imports an old home', async () => {
    const fx = await writeLegacyHome(home)
    const sennit = await start()
    const snap = await snapshot(sennit.port)
    expect(snap.projects).toEqual(fx.projects)
    expect(snap.sessions.map((s) => s.id)).toEqual(fx.sessions.map((s) => s.meta.id))
    expect(snap.features.map((f) => f.id)).toEqual([fx.feature.feature.id])
    expect(snap.settings.sleepAfterMinutes).toBe(fx.settings.sleepAfterMinutes)
    for (const s of fx.sessions) expect(await get(sennit.port, `/api/sessions/${s.meta.id}/events`)).toEqual(s.events)
    expect(await get(sennit.port, `/api/features/${fx.feature.feature.id}/spec?version=1`)).toEqual({ version: 1, markdown: fx.feature.specs[1] })
    expect(await get(sennit.port, `/api/features/${fx.feature.feature.id}/start`)).toEqual({ text: fx.feature.start })
  })

  it('a refused launch (beforeLoad rejects) on an old home neither imports nor creates sennit.db', async () => {
    await writeLegacyHome(home)
    const refused = new Error('another Sennit is running')
    await expect(start({ beforeLoad: async () => { throw refused } })).rejects.toBe(refused)
    expect((await fs.readdir(home)).filter((n) => n.startsWith('sennit.db'))).toEqual([])
  })

  it('imports an old home once: the next start prints no summary and keeps changes made since', async () => {
    await writeLegacyHome(home)
    const firstLog: string[] = []
    const first = await start({ log: (l) => firstLog.push(l) })
    expect(firstLog.join('\n')).toMatch(/imported your existing data/)
    const settings = (await snapshot(first.port)).settings
    expect((await post(first.port, '/api/settings', { ...settings, sleepAfterMinutes: 44 })).status).toBe(200)
    await first.shutdown()

    const secondLog: string[] = []
    const second = await start({ log: (l) => secondLog.push(l) })
    expect(secondLog).toEqual([])
    expect((await snapshot(second.port)).settings.sleepAfterMinutes).toBe(44)
  })

  it('a failed import leaves no database', async () => {
    await writeLegacyHome(home)
    await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ sleepAfterMinutes: -1 }))
    const err = (await start().then(() => undefined, (e: unknown) => e)) as Error
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(new RegExp(`^Sennit could not import your existing data from ${home.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}: `))
    expect(err.message).toContain(path.join(home, 'settings.json'))
    expect(err.message).toMatch(/Nothing was changed; your files are as they were\.$/)
    expect((await fs.readdir(home)).filter((n) => n.startsWith('sennit.db'))).toEqual([])
  })

  it('a failed import keeps a database that was already there', async () => {
    openStore(home).close()
    await writeLegacyHome(home)
    await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ sleepAfterMinutes: -1 }))
    const err = (await start().then(() => undefined, (e: unknown) => e)) as Error
    expect(err.message).toMatch(/^Sennit could not import your existing data from /)
    expect(err.message).toMatch(/Nothing was changed; your files are as they were\.$/)
    await expect(fs.stat(dbFile(home))).resolves.toBeDefined()
  })

  it('by default runs claude as resolveClaude finds it, and reports its error text when it finds none', async () => {
    const projectDir = path.join(home, 'project')
    await fs.mkdir(projectDir)
    const sennit = await start({ resolveClaude: async () => ({ error: 'Claude Code was not found on PATH.' }) })
    const project = await post(sennit.port, '/api/projects', { path: projectDir })
    const created = await post(sennit.port, '/api/sessions', {
      projectId: project.body.id, cwd: projectDir, model: 'm', permissionMode: 'default', prompt: 'hi',
    })
    const error = await waitFor(() => sennit.manager.get(created.body.id)?.error, 'session error')
    expect(error).toBe('Claude Code was not found on PATH.')
  })

  it('/api/quit calls onQuit after replying', async () => {
    let quits = 0
    const sennit = await start({ onQuit: () => { quits++ } })
    expect((await post(sennit.port, '/api/quit', { confirm: true })).status).toBe(200)
    await waitFor(() => (quits > 0 ? quits : undefined), 'onQuit')
    expect(quits).toBe(1)
  })

  it('/api/quit without onQuit shuts down', async () => {
    const sennit = await start()
    expect((await post(sennit.port, '/api/quit', {})).status).toBe(200)
    const deadline = Date.now() + 5_000
    for (;;) {
      const refused = await fetch(`http://127.0.0.1:${sennit.port}/`).then(() => false, () => true)
      if (refused) break
      if (Date.now() > deadline) throw new Error('server still answering')
      await new Promise((r) => setTimeout(r, 20))
    }
  })

  it('shutdown is idempotent and closes the server', async () => {
    const sennit = await start()
    await Promise.all([sennit.shutdown(), sennit.shutdown()])
    await sennit.shutdown()
    await expect(fetch(`http://127.0.0.1:${sennit.port}/`)).rejects.toThrow()
  })
})
