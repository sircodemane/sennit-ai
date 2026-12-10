import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Settings } from '../shared/types.ts'
import { fakeLaunch, tmpHome } from '../test/helpers.ts'
import { createSennit } from './app.ts'
import { dbFile, openDb } from './db/db.ts'
import { defaultSettings, loadSettings } from './store/settings.ts'

const TOKEN = 'settings-writes-token'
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

async function post(port: number, route: string, body: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sennit-token': TOKEN },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as any }
}

function stored(): Settings {
  const db = openDb(dbFile(home))
  try {
    return loadSettings(db)
  } finally {
    db.close()
  }
}

it('M1: a cache save racing gate saves does not bring back old gates; the stored row ends up the last change', async () => {
  const fake = fakeLaunch('hello.json')
  const sennit = await createSennit({
    home, port: 0, token: TOKEN, staticDir: null,
    resolveClaude: async () => ({ command: 'fake', version: '2.1.337' }),
    claudeCommand: async () => fake,
  })
  running.push(sennit)
  const projectDir = path.join(home, 'project')
  await fs.mkdir(projectDir)
  const project = await post(sennit.port, '/api/projects', { path: projectDir })
  const current = (await post(sennit.port, '/api/settings', defaultSettings())).body as Settings

  // A session start saves the cache while several settings changes are in flight.
  const created = post(sennit.port, '/api/sessions', { projectId: project.body.id, cwd: projectDir, model: 'm', permissionMode: 'default', prompt: 'hi' })
  const gates = (id: string) => ({ personal: [{ id, tool: 'shell', pattern: 'npm publish', action: 'block' }], projects: {} })
  // The gate saves go one after another (concurrent posts may reach the server in any order, and the last
  // one handled wins), all while the session start's cache save is in flight.
  for (const id of ['one', 'two', 'three']) {
    expect((await post(sennit.port, '/api/settings', { ...current, gates: gates(id) })).status).toBe(200)
  }
  await created
  // Wait for the cache save to land rather than for a fixed time.
  const deadline = Date.now() + 5_000
  while (stored().cache.cliVersion !== '2.1.337' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))

  const row = stored()
  expect(row.gates.personal.map((r) => r.id)).toEqual(['three'])
  expect(row.cache.cliVersion).toBe('2.1.337')
  const snap = (await post(sennit.port, '/api/settings', { ...row })).body as Settings
  expect(snap.gates.personal.map((r) => r.id)).toEqual(['three'])
  await fs.rm(fake.transcript, { force: true })
}, 20_000)

it('a settings save keeps the cache Sennit saved, not the stale copy the page sent', async () => {
  const fake = fakeLaunch('hello.json')
  const sennit = await createSennit({
    home, port: 0, token: TOKEN, staticDir: null,
    resolveClaude: async () => ({ command: 'fake', version: '2.1.337' }),
    claudeCommand: async () => fake,
  })
  running.push(sennit)
  const projectDir = path.join(home, 'project')
  await fs.mkdir(projectDir)
  const project = await post(sennit.port, '/api/projects', { path: projectDir })
  // The page's copy of the settings, taken before Sennit learned the CLI version.
  const stale = (await post(sennit.port, '/api/settings', defaultSettings())).body as Settings
  expect(stale.cache.cliVersion).toBeNull()

  await post(sennit.port, '/api/sessions', { projectId: project.body.id, cwd: projectDir, model: 'm', permissionMode: 'default', prompt: 'hi' })
  const deadline = Date.now() + 5_000
  while (stored().cache.cliVersion !== '2.1.337' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  expect(stored().cache.cliVersion).toBe('2.1.337')

  const reply = await post(sennit.port, '/api/settings', { ...stale, gates: { personal: [], projects: {} } })
  expect(reply.status).toBe(200)
  expect(reply.body.cache.cliVersion).toBe('2.1.337')
  expect(stored().cache.cliVersion).toBe('2.1.337')
  await fs.rm(fake.transcript, { force: true })
}, 20_000)

it("a settings save keeps the project defaults Sennit saved, not the page's stale copy", async () => {
  const fake = fakeLaunch('hello.json')
  const sennit = await createSennit({
    home, port: 0, token: TOKEN, staticDir: null,
    resolveClaude: async () => ({ command: 'fake', version: '2.1.337' }),
    claudeCommand: async () => fake,
  })
  running.push(sennit)
  const projectDir = path.join(home, 'project')
  await fs.mkdir(projectDir)
  const project = await post(sennit.port, '/api/projects', { path: projectDir })
  // The page's copy, taken before a session start recorded the project's model.
  const stale = (await post(sennit.port, '/api/settings', defaultSettings())).body as Settings
  await post(sennit.port, '/api/sessions', { projectId: project.body.id, cwd: projectDir, model: 'haiku', permissionMode: 'default', prompt: 'hi' })
  expect(stored().defaults[project.body.id]?.model).toBe('haiku')

  const reply = await post(sennit.port, '/api/settings', { ...stale, sleepAfterMinutes: 45 })
  expect(reply.status).toBe(200)
  expect(reply.body.defaults[project.body.id]?.model).toBe('haiku')
  expect(stored().defaults[project.body.id]?.model).toBe('haiku')
  expect(stored().sleepAfterMinutes).toBe(45)
  await fs.rm(fake.transcript, { force: true })
}, 20_000)
