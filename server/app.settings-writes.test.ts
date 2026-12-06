import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Settings } from '../shared/types.ts'
import { fakeLaunch, tmpHome } from '../test/helpers.ts'

// Every write of settings.json can be held up here, to make a slow write race a later one.
const hooks: { beforeWrite?: (file: string, value: unknown) => Promise<void> } = {}
vi.mock('./store/json-file.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('./store/json-file.ts')>()
  return {
    ...orig,
    writeJsonAtomic: async (file: string, value: unknown) => {
      await hooks.beforeWrite?.(file, value)
      return orig.writeJsonAtomic(file, value)
    },
  }
})
const { createSennit } = await import('./app.ts')
const { defaultSettings } = await import('./store/settings.ts')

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
  hooks.beforeWrite = undefined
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

it('M1: a slow cache save racing a gate save does not bring back the old gates', async () => {
  const fake = fakeLaunch('hello.json')
  let releaseCache!: () => void
  let cacheWriteStarted!: () => void
  const started = new Promise<void>((r) => { cacheWriteStarted = r })
  const cacheDone = new Promise<void>((r) => { releaseCache = r })
  let held = false
  hooks.beforeWrite = async (file, value) => {
    if (path.basename(file) !== 'settings.json' || held) return
    if ((value as Settings).cache?.cliVersion !== '2.1.337') return
    held = true // the first cache save: hold it until the gate save has gone through
    cacheWriteStarted()
    await Promise.race([cacheDone, new Promise((r) => setTimeout(r, 1500))])
  }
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
  await post(sennit.port, '/api/sessions', { projectId: project.body.id, cwd: projectDir, model: 'm', permissionMode: 'default', prompt: 'hi' })
  await started // the session is ready and its cache save is under way

  const newGates = [{ id: 'only', tool: 'shell', pattern: 'npm publish', action: 'block' }]
  const saving = post(sennit.port, '/api/settings', { ...current, gates: { personal: newGates, projects: {} } })
  await new Promise((r) => setTimeout(r, 200)) // without a queue, the gate save lands now
  releaseCache()
  expect((await saving).status).toBe(200)
  await new Promise((r) => setTimeout(r, 200))

  const onDisk = JSON.parse(await fs.readFile(path.join(home, 'settings.json'), 'utf8')) as Settings
  expect(onDisk.gates.personal).toEqual(newGates)
  await fs.rm(fake.transcript, { force: true })
}, 20_000)
