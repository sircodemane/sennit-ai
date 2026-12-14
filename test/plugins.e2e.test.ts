import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { formatArgv } from '../shared/plugins.ts'
import type { PluginCall, PluginFile, PluginManifest } from '../shared/plugins.ts'
import type { ProjectInfo, ServerEvent, SessionSummary } from '../shared/types.ts'
import { createSennit } from '../server/app.ts'
import { pluginsDir } from '../server/plugins/work.ts'
import { fakeLaunch, readTranscript, tmpHome } from './helpers.ts'
import { SseReader } from './http-harness.ts'
import { waitFor } from './wait.ts'

const run = promisify(execFile)
const TOKEN = 'plugins-e2e-token'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

describe('end to end: a plugin', () => {
  it('is built by a plain session, saved as version 1, reads project files only, writes and runs its commands', async () => {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const root = await fs.realpath(tmp.dir)
    const home = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    await fs.mkdir(home)
    await fs.mkdir(projectDir)
    await run('git', ['init', '-q'], { cwd: projectDir })
    await fs.writeFile(path.join(projectDir, 'README.md'), 'project\n')
    await fs.writeFile(path.join(root, 'outside.txt'), 'secret\n')

    const transcripts: string[] = []
    cleanups.push(() => Promise.all(transcripts.map((t) => fs.rm(t, { force: true }))))
    const sennit = await createSennit({
      home,
      port: 0,
      token: TOKEN,
      staticDir: null,
      // The scenario writes the plugin's files into the only folder under the plugins folder: the one create_plugin made.
      claudeCommand: async () => {
        const fake = fakeLaunch('plugin-build.json', { FAKE_PLUGINS_DIR: pluginsDir(home) })
        transcripts.push(fake.transcript)
        return fake
      },
      resolveClaude: async () => ({ command: 'fake-claude', version: '2.1.337' }),
      readClaudeInfo: false,
    })
    cleanups.push(() => sennit.shutdown())

    const base = `http://127.0.0.1:${sennit.port}`
    const api = async <T = unknown>(method: string, route: string, body?: unknown): Promise<T> => {
      const res = await fetch(`${base}${route}`, {
        method,
        headers: { 'x-sennit-token': TOKEN, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const json = (await res.json()) as T
      expect(res.status, `${method} ${route}: ${JSON.stringify(json)}`).toBe(200)
      return json
    }

    const opened = await SseReader.open(base, { token: TOKEN })
    expect(opened.status).toBe(200)
    const reader = opened.reader
    cleanups.push(async () => reader.close())

    const project = await api<ProjectInfo>('POST', '/api/projects', { path: projectDir })
    await api<SessionSummary>('POST', '/api/sessions', {
      projectId: project.id,
      cwd: projectDir,
      model: 'haiku',
      permissionMode: 'default',
      prompt: 'Build me a plugin that says hello.',
    })

    const saved = await reader.next(
      (e): e is Extract<ServerEvent, { type: 'plugins' }> => e.type === 'plugins' && e.plugins.some((p) => p.currentVersion === 1),
      'a plugin saved at version 1',
    )
    const plugin = saved.plugins.find((p) => p.currentVersion === 1)!
    expect(plugin).toMatchObject({ name: 'Hello', abilities: ['files.read', 'files.write', 'commands'] })

    // The plain session was launched able to reach the plugins folder.
    const argv: string[] = (await readTranscript(transcripts[0]!))[0].argv
    expect(argv[argv.indexOf('--add-dir') + 1]).toBe(pluginsDir(home))

    const files = await api<{ manifest: PluginManifest; files: PluginFile[]; version: number }>(
      'GET',
      `/api/plugins/${plugin.id}/files?source=version`,
    )
    expect(files.version).toBe(1)
    const hi = files.manifest.commands.hi!
    const forever = files.manifest.commands.forever!
    // The program is node's absolute path: a bare program would be looked up on the PATH only.
    expect(path.isAbsolute(hi[0]!)).toBe(true)
    expect(hi.slice(1)).toEqual(['-e', "console.log('hi')"])
    expect(files.manifest).toEqual({
      name: 'Hello',
      description: 'Says hello.',
      abilities: ['files.read', 'files.write', 'commands'],
      commands: { hi, forever },
    })
    const text = Object.fromEntries(files.files.map((f) => [f.path, Buffer.from(f.base64, 'base64').toString('utf8')]))
    expect(Object.keys(text).sort()).toEqual(['index.html', 'sennit-plugin.json'])
    expect(text['index.html']).toBe('<!doctype html><h1>Hello</h1>')

    // files.read is at its default, allow: a project file is read, a path out of the project is refused.
    // The page announces the plugin on its own event stream before calling.
    const page = 'e2e-page-0001'
    const pageStream = await SseReader.open(base, { token: TOKEN, page })
    cleanups.push(async () => pageStream.reader.close())
    const announced = await fetch(`${base}/api/page/plugin`, {
      method: 'POST',
      headers: { 'x-sennit-token': TOKEN, 'x-sennit-page': page, 'content-type': 'application/json' },
      body: JSON.stringify({ open: { pluginId: plugin.id, projectId: project.id, besideSessionId: null } }),
    })
    expect(announced.status).toBe(200)
    const call = async (c: PluginCall, from = page): Promise<unknown> => {
      const res = await fetch(`${base}/api/plugins/${plugin.id}/call`, {
        method: 'POST',
        headers: { 'x-sennit-token': TOKEN, 'x-sennit-page': from, 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, source: 'version', call: c }),
      })
      return res.json()
    }
    expect(await call({ op: 'files.read', path: 'README.md' })).toEqual({ ok: true, result: 'project\n' })
    expect(await call({ op: 'files.read', path: '../outside.txt' })).toEqual({ ok: false, error: 'outside the project' })

    // Each ask arrives on the event stream; answering it settles the call that raised it.
    let seen = 0
    const nextAsk = async () => {
      const opened = await reader.next(
        (e): e is Extract<ServerEvent, { type: 'plugin.ask.opened' }> => e.type === 'plugin.ask.opened',
        `ask ${++seen}`,
      )
      return opened.ask
    }
    const answer = (id: string, allow: boolean, always: boolean) => api('POST', `/api/plugin-asks/${id}/answer`, { allow, always })

    // files.write is at its default, ask: allowing once writes the file into the project.
    const writing = call({ op: 'files.write', path: 'notes/out.txt', content: 'written\n' })
    const writeAsk = await nextAsk()
    expect(writeAsk).toMatchObject({ pluginId: plugin.id, ability: 'files.write', what: 'write notes/out.txt' })
    await answer(writeAsk.id, true, false)
    expect(await writing).toEqual({ ok: true, result: null })
    expect(await fs.readFile(path.join(projectDir, 'notes', 'out.txt'), 'utf8')).toBe('written\n')

    // A command never run before asks as a new one; always allow approves it, so the second run does not ask.
    const running = call({ op: 'run', command: 'hi' })
    const runAsk = await nextAsk()
    expect(runAsk).toMatchObject({ ability: 'commands', what: `run a new command, hi (${formatArgv(hi)})` })
    await answer(runAsk.id, true, true)
    expect(await running).toEqual({ ok: true, result: { exitCode: 0, stdout: 'hi\n', stderr: '', truncated: false } })
    expect(await call({ op: 'run', command: 'hi' })).toEqual({ ok: true, result: { exitCode: 0, stdout: 'hi\n', stderr: '', truncated: false } })
    expect(seen).toBe(2)

    // A page that has nothing open cannot call.
    const idle = 'e2e-page-0002'
    const idleStream = await SseReader.open(base, { token: TOKEN, page: idle })
    cleanups.push(async () => idleStream.reader.close())
    expect(await call({ op: 'files.read', path: 'README.md' }, idle)).toEqual({ ok: false, error: 'the plugin is not open in this page' })

    // Closing the plugin (announcing nothing open) stops a command that never exits, with its process.
    const pidFile = path.join(projectDir, 'forever.pid')
    const endless = call({ op: 'run', command: 'forever' })
    const foreverAsk = await nextAsk()
    expect(foreverAsk.what).toBe(`run a new command, forever (${formatArgv(forever)})`) // new, though the gate is now allow
    await answer(foreverAsk.id, true, false)
    const pid = Number(await waitFor(() => fs.readFile(pidFile, 'utf8').catch(() => ''), 'the endless command to start'))
    const closed = await fetch(`${base}/api/page/plugin`, {
      method: 'POST',
      headers: { 'x-sennit-token': TOKEN, 'x-sennit-page': page, 'content-type': 'application/json' },
      body: JSON.stringify({ open: null }),
    })
    expect(closed.status).toBe(200)
    expect(await endless).toEqual({ ok: false, error: 'stopped' })
    expect(() => process.kill(pid, 0)).toThrow() // a stopped run settles only once its process is gone
  }, 30_000)
})
