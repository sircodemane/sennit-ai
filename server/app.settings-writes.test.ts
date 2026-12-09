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
  const saves = ['one', 'two', 'three'].map((id) => post(sennit.port, '/api/settings', { ...current, gates: gates(id) }))
  const results = await Promise.all(saves)
  expect(results.map((r) => r.status)).toEqual([200, 200, 200])
  await created
  await new Promise((r) => setTimeout(r, 300))

  const row = stored()
  expect(row.gates.personal.map((r) => r.id)).toEqual(['three'])
  expect(row.cache.cliVersion).toBe('2.1.337')
  const snap = (await post(sennit.port, '/api/settings', { ...row })).body as Settings
  expect(snap.gates.personal.map((r) => r.id)).toEqual(['three'])
  await fs.rm(fake.transcript, { force: true })
}, 20_000)
