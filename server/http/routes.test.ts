import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { ServerEvent, SessionSummary } from '../../shared/types.ts'
import { startTestServer, TOKEN } from '../../test/http-harness.ts'
import { waitFor } from '../../test/wait.ts'
import type { TestServer } from '../../test/http-harness.ts'
import { tmpHome } from '../../test/helpers.ts'
import { samePath } from '../paths.ts'
import { PickerBusy, PickerUnavailable } from '../pick-folder.ts'
import { resolveStatic } from './routes.ts'

const run = promisify(execFile)

const servers: TestServer[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()))
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function start(opts: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const s = await startTestServer(opts)
  servers.push(s)
  return s
}

type Of<T extends ServerEvent['type']> = Extract<ServerEvent, { type: T }>
const is = <T extends ServerEvent['type']>(type: T, pred: (e: Of<T>) => boolean = () => true) =>
  (e: ServerEvent): e is Of<T> => e.type === type && pred(e as Of<T>)

async function addProject(s: TestServer, dir = s.projectDir) {
  const res = await s.api('POST', '/api/projects', { path: dir })
  expect(res.status).toBe(200)
  return res.body as { id: string; path: string }
}

async function newSession(s: TestServer, projectId: string, cwd: string, prompt?: string): Promise<SessionSummary> {
  const res = await s.api('POST', '/api/sessions', { projectId, cwd, model: 'haiku', permissionMode: 'default', ...(prompt ? { prompt } : {}) })
  expect(res.status).toBe(200)
  return res.body as SessionSummary
}

describe('HTTP API', { timeout: 60_000 }, () => {
  it('full flow: add a project, start a session with a prompt, follow it over SSE', async () => {
    const s = await start()
    const sse = await s.events()
    await sse.next(is('snapshot'), 'snapshot')
    expect(sse.events[0].type).toBe('snapshot')

    const project = await addProject(s)
    expect(project).toMatchObject({ name: 'project' })
    expect(samePath(project.path, await fs.realpath(s.projectDir))).toBe(true) // projects store their real path
    const projectsEvent = await sse.next(is('projects'), 'projects event')
    expect(projectsEvent.projects).toEqual([project])

    const created = await newSession(s, project.id, project.path, 'Say hi')
    expect(created).toMatchObject({ projectId: project.id, title: 'Say hi', state: 'starting' })
    await sse.next(is('session.updated', (e) => e.session.id === created.id), 'session.updated')
    const text = await sse.next(is('session.event', (e) => e.sessionId === created.id && e.envelope.event.type === 'assistant.text'), 'assistant text')
    expect(text.envelope.event).toMatchObject({ type: 'assistant.text', text: 'hi' })
    await sse.next(is('session.updated', (e) => e.session.id === created.id && e.session.state === 'done_unread'), 'done_unread')

    const log = await s.api('GET', `/api/sessions/${created.id}/events`)
    expect(log.status).toBe(200)
    expect(log.body.map((e: { event: { type: string } }) => e.event.type)).toContain('assistant.text')

    expect(await s.api('POST', `/api/sessions/${created.id}/viewed`)).toMatchObject({ status: 200, body: {} })
    expect(s.manager.get(created.id)?.state).toBe('idle')
    expect(await s.api('POST', `/api/sessions/${created.id}/rename`, { title: 'Renamed' })).toMatchObject({ status: 200, body: {} })
    expect(s.manager.get(created.id)?.title).toBe('Renamed')

    const sent = await s.api('POST', `/api/sessions/${created.id}/send`, { text: 'again', mode: 'next' })
    expect(sent.status).toBe(200)
    expect(typeof sent.body.messageId).toBe('string')

    expect(await s.api('POST', `/api/sessions/${created.id}/delete`)).toMatchObject({ status: 200, body: {} })
    await sse.next(is('session.removed', (e) => e.sessionId === created.id), 'session.removed')
    expect((await s.api('GET', `/api/sessions/${created.id}/events`)).status).toBe(404)
  })

  it('two tabs answer the same decision: one 200, one 409, one decision.closed (Review Focus 3)', async () => {
    const s = await start({ scenarios: ['decision-idle.json'] })
    const sse = await s.events()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'build it')
    const opened = await sse.next(is('decision.opened', (e) => e.decision.sessionId === created.id), 'decision.opened')
    const id = opened.decision.id

    const answers = await Promise.all([
      s.api('POST', `/api/decisions/${id}/answer`, { kind: 'allow' }),
      s.api('POST', `/api/decisions/${id}/answer`, { kind: 'deny', message: 'no' }),
    ])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(answers.find((a) => a.status === 200)?.body).toEqual({})
    expect(answers.find((a) => a.status === 409)?.body).toEqual({ error: 'already answered or withdrawn' })

    await sse.next(is('decision.closed', (e) => e.id === id), 'decision.closed')
    // A later broadcast is a barrier: any second decision.closed would already be in the stream.
    expect((await s.api('POST', '/api/health/refresh')).status).toBe(200)
    await sse.next(is('health'), 'health')
    expect(sse.events.filter(is('decision.closed', (e) => e.id === id))).toHaveLength(1)
    expect(s.inbox.list()).toEqual([])
  })

  it('quit asks first while a session is working; confirm quits after replying', async () => {
    const s = await start({ scenarios: ['busy.json'] })
    const sse = await s.events()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'work')
    await sse.next(is('session.updated', (e) => e.session.id === created.id && e.session.state === 'working'), 'working')

    expect(await s.api('POST', '/api/quit', {})).toMatchObject({ status: 409, body: { working: 1 } })
    expect(await s.api('POST', '/api/quit')).toMatchObject({ status: 409, body: { working: 1 } })
    expect(s.calls.quit).toBe(0)
    expect((await s.api('POST', '/api/quit', { confirm: 'yes' })).status).toBe(400)

    expect(await s.api('POST', '/api/quit', { confirm: true })).toMatchObject({ status: 200, body: {} })
    await waitFor(() => s.calls.quit === 1, 'quit called')
  })

  it('quit with nothing working replies {} and quits', async () => {
    const s = await start()
    expect(await s.api('POST', '/api/quit', {})).toMatchObject({ status: 200, body: {} })
    await waitFor(() => s.calls.quit === 1, 'quit called')
  })

  it('interrupts a working session', async () => {
    const s = await start({ scenarios: ['busy.json'] })
    const sse = await s.events()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'work')
    await sse.next(is('session.updated', (e) => e.session.id === created.id && e.session.state === 'working'), 'working')
    expect(await s.api('POST', `/api/sessions/${created.id}/interrupt`)).toMatchObject({ status: 200, body: {} })
  })

  it('changes settings and answers the session', async () => {
    const s = await start()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'hi')
    const res = await s.api('POST', `/api/sessions/${created.id}/settings`, { permissionMode: 'acceptEdits' })
    expect(res.status).toBe(200)
    expect(res.body.permissionMode).toBe('acceptEdits')
    expect(s.manager.get(created.id)?.permissionMode).toBe('acceptEdits')
  })

  it('rejects an empty or blank effort and trims the model', async () => {
    const s = await start()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'hi')
    const url = `/api/sessions/${created.id}/settings`
    expect((await s.api('POST', url, { effort: '' })).status).toBe(400)
    expect((await s.api('POST', url, { effort: '   ' })).status).toBe(400)
    const res = await s.api('POST', url, { model: ' sonnet ' })
    expect(res.status).toBe(200)
    expect(res.body.model).toBe('sonnet')
  })

  it('rejects an empty change and bypassPermissions', async () => {
    const s = await start()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'hi')
    const url = `/api/sessions/${created.id}/settings`
    expect((await s.api('POST', url, {})).status).toBe(400)
    expect((await s.api('POST', url, { permissionMode: 'bypassPermissions' })).status).toBe(400)
    expect((await s.api('POST', url, { model: '' })).status).toBe(400)
    expect((await s.api('POST', url, { effort: 5 })).status).toBe(400)
    expect((await s.api('POST', `/api/sessions/nope/settings`, { model: 'haiku' })).status).toBe(404)
  })

  it('answers a refusal with 409 and Claude’s reason', async () => {
    const file = path.join(await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'sennit-scn-')), 'refuse.json')
    cleanups.push(() => fs.rm(path.dirname(file), { recursive: true, force: true }))
    await fs.writeFile(file, JSON.stringify({
      initialize: { hook_on_failure_supported: true, hooks_applied: true, claude_code_version: '2.1.337', account: { email: 'test@example.invalid' }, models: [] },
      steps: [],
      controlReplies: { 'set_model!error': 'Unknown model' },
    }))
    const s = await start({ scenarios: [file] })
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path)
    await waitFor(() => s.manager.get(created.id)?.state === 'idle', 'session ready')
    const res = await s.api('POST', `/api/sessions/${created.id}/settings`, { model: 'opus' })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('Claude refused the model change: Unknown model')
  })

  it('reads a task’s output and stops it', async () => {
    const s = await start({ scenarios: ['background-output.json'] })
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'start')
    await waitFor(() => s.manager.get(created.id)?.liveTasks.length === 1, 'task live')
    expect(await s.api('GET', `/api/sessions/${created.id}/tasks/bg1/output`)).toMatchObject({ status: 200, body: { output: 'ready\n', totalBytes: 6, truncated: false } })
    expect(await s.api('POST', `/api/sessions/${created.id}/tasks/bg1/stop`)).toMatchObject({ status: 200, body: {} })
    expect(await s.api('POST', `/api/sessions/${created.id}/tasks/clear-finished`)).toMatchObject({ status: 200, body: {} })
  })

  it('output for a session with no Claude running is 409 with the restart text', async () => {
    const s = await start()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path) // no prompt: Claude is not started
    expect(await s.api('GET', `/api/sessions/${created.id}/tasks/bg1/output`)).toMatchObject({ status: 409, body: { error: "Output isn't available after Claude restarted." } })
  })

  it('stop for a session with no Claude running is 409', async () => {
    const s = await start()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path) // no prompt: Claude is not started
    expect(await s.api('POST', `/api/sessions/${created.id}/tasks/bg1/stop`)).toMatchObject({ status: 409, body: { error: "Claude isn't running, so this task can't be stopped." } })
  })

  it('a refused output request is 409 "No output for this task."', async () => {
    const s = await start({ scenarios: ['background-refused.json'] })
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'start')
    await waitFor(() => s.manager.get(created.id)?.liveTasks.length === 1, 'task live')
    expect(await s.api('GET', `/api/sessions/${created.id}/tasks/bg1/output`)).toMatchObject({ status: 409, body: { error: 'No output for this task.' } })
  })

  it('settings: validated, saved, broadcast', async () => {
    const s = await start()
    const sse = await s.events()
    const bad = await s.api('POST', '/api/settings', { ...s.getSettings(), sleepAfterMinutes: -1 })
    expect(bad).toMatchObject({ status: 400, body: { error: 'sleepAfterMinutes must be a positive number' } })
    expect(s.workflow.calls.filter((c) => c.method === 'gatesChanged')).toEqual([])

    const next = { ...s.getSettings(), sleepAfterMinutes: 45 }
    const ok = await s.api('POST', '/api/settings', next)
    expect(ok).toMatchObject({ status: 200, body: { sleepAfterMinutes: 45 } })
    expect(s.getSettings().sleepAfterMinutes).toBe(45)
    expect(s.workflow.calls.filter((c) => c.method === 'gatesChanged')).toHaveLength(1) // a push waiting on the gate may go now
    const event = await sse.next(is('settings'), 'settings event')
    expect(event.settings.sleepAfterMinutes).toBe(45)
  })

  it('health refresh returns and broadcasts health', async () => {
    const s = await start()
    const sse = await s.events()
    const res = await s.api('POST', '/api/health/refresh')
    expect(res).toMatchObject({ status: 200, body: { claude: { status: 'ok' } } })
    expect(s.calls.refreshHealth).toBe(1)
    await sse.next(is('health'), 'health event')
  })

  it('deletes a project and broadcasts the new list', async () => {
    const s = await start()
    const sse = await s.events()
    const project = await addProject(s)
    await sse.next(is('projects', (e) => e.projects.length === 1), 'project added')
    expect(await s.api('POST', `/api/projects/${project.id}/delete`)).toMatchObject({ status: 200, body: {} })
    await sse.next(is('projects', (e) => e.projects.length === 0), 'project removed')
    expect(s.projects.list()).toEqual([])
  })

  it('deleting a project stops its sessions, closes their decisions and cleans its settings', async () => {
    const s = await start({ scenarios: ['decision-idle.json'] })
    const sse = await s.events()
    const project = await addProject(s)
    const created = await newSession(s, project.id, project.path, 'go')
    const opened = await sse.next(is('decision.opened', (e) => e.decision.sessionId === created.id), 'decision.opened')
    const settings = s.getSettings()
    await s.app.setSettings({
      ...settings,
      gates: { ...settings.gates, projects: { [project.id]: [{ id: 'r1', tool: 'shell', pattern: 'git push', action: 'ask' }] } },
      defaults: { ...settings.defaults, [project.id]: { model: 'haiku', permissionMode: 'default' } },
    })
    expect(await s.api('POST', `/api/projects/${project.id}/delete`)).toMatchObject({ status: 200, body: {} })
    await sse.next(is('decision.closed', (e) => e.id === opened.decision.id), 'decision closed')
    await sse.next(is('session.removed', (e) => e.sessionId === created.id), 'session removed')
    await sse.next(is('settings', (e) => !(project.id in e.settings.gates.projects) && !(project.id in e.settings.defaults)), 'settings cleaned')
    await sse.next(is('projects', (e) => e.projects.length === 0), 'project removed')
    expect(s.manager.get(created.id)).toBeUndefined()
    expect(s.getSettings().gates.projects[project.id]).toBeUndefined()
    expect(s.getSettings().defaults[project.id]).toBeUndefined()
  })

  it('renames a project: 200 and a projects broadcast; an empty name is 400', async () => {
    const s = await start()
    const sse = await s.events()
    const project = await addProject(s)
    expect(await s.api('POST', `/api/projects/${project.id}/rename`, { name: 'Better name' })).toMatchObject({ status: 200, body: { id: project.id, name: 'Better name' } })
    await sse.next(is('projects', (e) => e.projects[0]?.name === 'Better name'), 'renamed')
    expect(await s.api('POST', `/api/projects/${project.id}/rename`, { name: '  ' })).toMatchObject({ status: 400 })
  })

  it('worktrees: the folder alone outside git; root and worktrees in a repo; sessions may start in either', async () => {
    const s = await start()
    const plain = await addProject(s)
    expect(await s.api('GET', `/api/projects/${plain.id}/worktrees`)).toMatchObject({ status: 200, body: [{ path: plain.path }] })

    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const repo = path.join(tmp.dir, 'repo')
    await fs.mkdir(repo)
    const git = (args: string[]) => run('git', args, { cwd: repo })
    await git(['init'])
    await git(['config', 'user.name', 'Test'])
    await git(['config', 'user.email', 'test@example.com'])
    await git(['config', 'commit.gpgsign', 'false'])
    await git(['commit', '--allow-empty', '-m', 'init'])
    const wtDir = path.join(tmp.dir, 'wt')
    await git(['worktree', 'add', '-b', 'feature', wtDir])

    const project = await addProject(s, repo)
    expect(project.path).toBe(await fs.realpath(repo))
    const res = await s.api('GET', `/api/projects/${project.id}/worktrees`)
    expect(res.status).toBe(200)
    const wts = res.body as { path: string; branch?: string }[]
    expect(wts).toHaveLength(2)
    expect(wts[0].path).toBe(project.path)
    // git and Sennit report real paths; the temp folder may be reached through a link (macOS /var, Windows 8.3 names).
    const realRepo = await fs.realpath(repo)
    const realWt = await fs.realpath(wtDir)
    expect(wts.some((w) => samePath(w.path, realRepo))).toBe(true)
    const wt = wts.find((w) => samePath(w.path, realWt))
    expect(wt?.branch).toBe('feature')

    const inWorktree = await newSession(s, project.id, wt!.path)
    expect(samePath(inWorktree.cwd, realWt)).toBe(true)
    const wtLink = path.join(tmp.dir, 'wt-link')
    await fs.symlink(wtDir, wtLink, 'junction')
    await newSession(s, project.id, wtLink)
    const elsewhere = await s.api('POST', '/api/sessions', { projectId: project.id, cwd: tmp.dir, model: 'haiku', permissionMode: 'default' })
    expect(elsewhere).toMatchObject({ status: 400, body: { error: "Pick the project folder, one of its worktrees, or a feature's clone." } })
  })

  it("lists a feature clone's session folder and starts sessions in it; legacy worktree features are not listed", async () => {
    const s = await start()
    const project = await addProject(s)
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const otherDir = path.join(tmp.dir, 'other')
    const clone = path.join(tmp.dir, 'a-clone')
    const cloneCwd = path.join(clone, 'pkg') // the project is a subfolder of its repo
    const legacy = path.join(tmp.dir, 'old-wt')
    for (const d of [otherDir, cloneCwd, legacy]) await fs.mkdir(d, { recursive: true })
    const other = await addProject(s, otherDir)
    s.workflow.features.push(
      { id: 'c1', projectId: project.id, title: 'C', tasks: [], clone: { path: clone, sessionCwd: cloneCwd, branch: 'sennit/c' } } as never,
      { id: 'c2', projectId: project.id, title: 'L', tasks: [], worktree: { path: legacy, branch: 'sennit/l' } } as never,
      { id: 'c3', projectId: other.id, title: 'O', tasks: [], clone: { path: path.join(tmp.dir, 'x'), sessionCwd: path.join(tmp.dir, 'x'), branch: 'sennit/o' } } as never,
    )
    const res = await s.api('GET', `/api/projects/${project.id}/worktrees`)
    // What matters here is which features' folders are listed, whatever git worktrees the project has.
    expect(res.body[0]).toEqual({ path: project.path })
    expect(res.body).toContainEqual({ path: cloneCwd, branch: 'sennit/c' })
    const paths = (res.body as { path: string }[]).map((w) => w.path)
    expect(paths).not.toContain(legacy) // a legacy worktree feature: not offered
    expect(paths).not.toContain(path.join(tmp.dir, 'x')) // another project's clone
    const created = await newSession(s, project.id, cloneCwd)
    expect(samePath(created.cwd, cloneCwd)).toBe(true)
    const refused = await s.api('POST', '/api/sessions', { projectId: project.id, cwd: legacy, model: 'haiku', permissionMode: 'default' })
    expect(refused.status).toBe(400)
  })

  const feature = (id: string, projectId: string) => ({ id, projectId, title: 'F', tasks: [] }) as never

  it('routes feature calls and 404s unknown features', async () => {
    const s = await start()
    const project = await addProject(s)
    s.workflow.features.push(feature('f1', project.id))
    const missing = 'nope'
    for (const [method, route, body] of [
      ['POST', `/api/features/${missing}/act`, { type: 'plan_it' }],
      ['GET', `/api/features/${missing}/spec`, undefined],
      ['GET', `/api/features/${missing}/start`, undefined],
      ['GET', `/api/features/${missing}/tasks/t1/diff`, undefined],
      ['GET', `/api/features/${missing}/tasks/t1/reviews`, undefined],
      ['POST', `/api/features/${missing}/delete`, { removeClone: false }],
      ['POST', `/api/projects/${missing}/features`, { title: 'x' }],
    ] as const) {
      const res = await s.api(method, route, body)
      expect(res.status, `${method} ${route}`).toBe(404)
    }
    expect((await s.api('POST', '/api/features/nope/act', { type: 'plan_it' })).body).toEqual({ error: 'Unknown feature: nope' })

    expect(await s.api('POST', '/api/features/f1/act', { type: 'request_changes', taskId: 't1', note: 'redo' })).toMatchObject({ status: 200, body: { id: 'f1' } })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'act', args: ['f1', { type: 'request_changes', taskId: 't1', note: 'redo' }] })
    expect(await s.api('POST', '/api/features/f1/act', { type: 'merge' })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^type must be one of: / ) } })

    expect(await s.api('POST', `/api/projects/${project.id}/features`, { title: 'Add it', start: 'go' })).toMatchObject({ status: 200, body: { id: 'f1' } })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'create', args: [project.id, 'Add it', 'go'] })
    expect(await s.api('POST', `/api/projects/${project.id}/features`, {})).toMatchObject({ status: 400, body: { error: 'title must be text.' } })

    expect(await s.api('GET', '/api/features/f1/spec')).toMatchObject({ status: 404, body: { error: 'No spec yet.' } })
    await s.api('GET', '/api/features/f1/spec?version=2')
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'spec', args: ['f1', 2] })
    expect(await s.api('GET', '/api/features/f1/spec?version=10')).toMatchObject({ status: 404 })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'spec', args: ['f1', 10] })
    for (const v of ['0', 'x', '1.5', '-1', '']) {
      expect(await s.api('GET', `/api/features/f1/spec?version=${v}`), v).toMatchObject({ status: 400, body: { error: 'version must be a positive whole number.' } })
    }
    expect(await s.api('GET', '/api/features/f1/start')).toMatchObject({ status: 200, body: { text: 'start text' } })
    expect(await s.api('GET', '/api/features/f1/tasks/t1/diff')).toMatchObject({ status: 200, body: [] })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'diff', args: ['f1', 't1'] })
    expect(await s.api('GET', '/api/features/f1/tasks/t1/reviews')).toMatchObject({ status: 200, body: [] })

    expect(await s.api('POST', '/api/features/f1/delete', {})).toMatchObject({ status: 400, body: { error: 'removeClone must be true or false.' } })
    expect(await s.api('POST', '/api/features/f1/delete', { removeClone: true })).toMatchObject({ status: 200, body: {} })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'remove', args: ['f1', { removeClone: true }] })
    s.workflow.removeResult = { cloneError: 'could not remove it' }
    expect(await s.api('POST', '/api/features/f1/delete', { removeClone: true })).toMatchObject({ status: 200, body: { cloneError: 'could not remove it' } })

    s.workflow.unpushedResult = 3
    expect(await s.api('GET', '/api/features/f1/unpushed')).toMatchObject({ status: 200, body: { count: 3 } })
    expect(s.workflow.calls.at(-1)).toEqual({ method: 'unpushed', args: ['f1'] })
    expect(await s.api('GET', `/api/features/${missing}/unpushed`)).toMatchObject({ status: 404 })
  })

  it('will not delete a project that has features', async () => {
    const s = await start()
    const project = await addProject(s)
    const settings = s.getSettings()
    await s.app.setSettings({ ...settings, workflow: { ...settings.workflow, projects: { [project.id]: { setupCommand: 'npm ci' } } } })
    s.workflow.features.push(feature('f1', project.id))
    expect(await s.api('POST', `/api/projects/${project.id}/delete`)).toMatchObject({ status: 400, body: { error: "Delete this project's features first." } })
    expect(s.projects.get(project.id)).toBeDefined()
    s.workflow.features.length = 0
    expect(await s.api('POST', `/api/projects/${project.id}/delete`)).toMatchObject({ status: 200, body: {} })
    expect(s.getSettings().workflow.projects[project.id]).toBeUndefined()
  })

  it('unknown ids are 404; bad shapes and failed handlers are 400 without a stack', async () => {
    const s = await start()
    const project = await addProject(s)
    const missing = '00000000-0000-0000-0000-000000000000'
    for (const [method, route, body] of [
      ['GET', `/api/sessions/${missing}/events`, undefined],
      ['POST', `/api/sessions/${missing}/send`, { text: 'hi', mode: 'next' }],
      ['POST', `/api/sessions/${missing}/cancel-message`, { messageId: 'm' }],
      ['POST', `/api/sessions/${missing}/interrupt`, undefined],
      ['POST', `/api/sessions/${missing}/tasks/t1/stop`, undefined],
      ['GET', `/api/sessions/${missing}/tasks/t1/output`, undefined],
      ['POST', `/api/sessions/${missing}/tasks/clear-finished`, undefined],
      ['POST', `/api/sessions/${missing}/viewed`, undefined],
      ['POST', `/api/sessions/${missing}/rename`, { title: 't' }],
      ['POST', `/api/sessions/${missing}/delete`, undefined],
      ['POST', `/api/projects/${missing}/delete`, undefined],
      ['POST', `/api/projects/${missing}/rename`, { name: 'n' }],
      ['GET', `/api/projects/${missing}/worktrees`, undefined],
      ['POST', '/api/sessions', { projectId: missing, cwd: s.projectDir, model: 'haiku', permissionMode: 'default' }],
    ] as const) {
      const res = await s.api(method, route, body)
      expect(res.status, `${method} ${route}`).toBe(404)
      expect(typeof res.body.error, `${method} ${route}`).toBe('string')
    }

    const created = await newSession(s, project.id, project.path)
    const bad = [
      ['/api/projects', { path: 42 }],
      ['/api/projects', { path: path.join(s.projectDir, 'nope') }],
      ['/api/projects', [1, 2]],
      ['/api/sessions', { projectId: project.id, cwd: project.path, model: 'haiku', permissionMode: 'bypassPermissions' }],
      ['/api/sessions', { projectId: project.id, cwd: project.path, model: 7, permissionMode: 'default' }],
      ['/api/sessions', { projectId: project.id, cwd: project.path, model: 'haiku', permissionMode: 'default', prompt: 5 }],
      [`/api/sessions/${created.id}/send`, { text: 'hi', mode: 'sometime' }],
      [`/api/sessions/${created.id}/send`, { mode: 'next' }],
      [`/api/sessions/${created.id}/send`, { text: '   ', mode: 'next' }],
      [`/api/sessions/${created.id}/cancel-message`, {}],
      [`/api/sessions/${created.id}/rename`, { title: '' }],
      [`/api/sessions/${created.id}/rename`, {}],
      [`/api/decisions/${missing}/answer`, { kind: 'maybe' }],
      [`/api/decisions/${missing}/answer`, { kind: 'answers', answers: { q: 1 } }],
      ['/api/settings', 'null'],
    ] as const
    for (const [route, body] of bad) {
      const res = await s.api('POST', route, body)
      expect(res.status, `${route} ${JSON.stringify(body)}`).toBe(400)
      expect(typeof res.body.error).toBe('string')
      expect(res.body.error).not.toMatch(/\n\s+at /)
    }
    expect(await s.api('POST', `/api/decisions/${missing}/answer`, { kind: 'allow' })).toMatchObject({ status: 409 })
  })

  it('bodies: invalid JSON is 400, over 1 MiB is 413, empty is fine where none is needed', async () => {
    const s = await start()
    expect(await s.api('POST', '/api/projects', '{"path":')).toMatchObject({ status: 400 })
    expect((await s.api('POST', '/api/health/refresh', '')).status).toBe(200)
    const big = JSON.stringify({ path: 'x'.repeat(1024 * 1024) })
    const res = await s.api('POST', '/api/projects', big)
    expect(res.status).toBe(413)
    expect(typeof res.body.error).toBe('string')
    expect(s.projects.list()).toEqual([])
    // Chunked, with no content-length: cut off while reading.
    const chunk = new TextEncoder().encode('x'.repeat(256 * 1024))
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 6) c.enqueue(chunk)
        else c.close()
      },
    })
    const chunked = await fetch(`${s.base}/api/projects`, {
      method: 'POST', headers: { 'x-sennit-token': 'test-token', 'content-type': 'application/json' }, body: stream, duplex: 'half',
    } as RequestInit)
    expect(chunked.status).toBe(413)
    expect(await chunked.json()).toEqual({ error: expect.any(String) })
    // The server is still fine afterwards.
    expect((await s.api('POST', '/api/health/refresh')).status).toBe(200)
  })

  it('unknown API routes are 404, known paths with another method 405; API replies are no-store and nosniff', async () => {
    const s = await start()
    const unknown = await s.api('GET', '/api/nope')
    expect(unknown).toMatchObject({ status: 404, body: { error: expect.any(String) } })
    expect((await s.api('GET', '/api')).status).toBe(404)
    expect((await s.api('POST', '/api/sessions/x/unknown-verb')).status).toBe(404)
    const wrong = await s.api('GET', '/api/quit')
    expect(wrong.status).toBe(405)
    expect(wrong.headers.get('allow')).toBe('POST')
    expect((await s.api('DELETE', '/api/settings')).status).toBe(405)
    for (const r of [unknown, wrong, await s.api('POST', '/api/health/refresh')]) {
      expect(r.headers.get('cache-control')).toBe('no-store')
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
      expect(r.headers.get('content-type')).toMatch(/^application\/json/)
    }
  })

  it('refuses requests that fail the security check with its status and { error }', async () => {
    const s = await start()
    const noToken = await fetch(`${s.base}/api/sessions/x/events`)
    expect(noToken.status).toBe(401)
    expect(await noToken.json()).toEqual({ error: 'Missing or wrong token.' })
    expect(noToken.headers.get('x-content-type-options')).toBe('nosniff')
    const wrongType = await fetch(`${s.base}/api/health/refresh`, { method: 'POST', headers: { 'x-sennit-token': 'test-token', 'content-type': 'text/plain' }, body: '{}' })
    expect(wrongType.status).toBe(415)
    // M4: no token in the query, even on the event stream (R4 sends it as a header).
    const viaQuery = await fetch(`${s.base}/api/events?t=test-token`)
    expect(viaQuery.status).toBe(401)
    await viaQuery.body?.cancel()
  })
})

describe('resolveStatic', () => {
  it('serves regular files inside the folder, falls back for the rest, and never leaves it', async () => {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    const dir = path.join(tmp.dir, 'web')
    await fs.mkdir(path.join(dir, 'assets'), { recursive: true })
    await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html>')
    await fs.writeFile(path.join(dir, 'assets', 'app.js'), 'x')
    await fs.writeFile(path.join(tmp.dir, 'secret.txt'), 'secret')

    expect(await resolveStatic(dir, '/assets/app.js')).toEqual({ kind: 'file', file: path.join(dir, 'assets', 'app.js'), size: 1 })
    expect(await resolveStatic(dir, '/assets/%61pp.js')).toMatchObject({ kind: 'file' })
    expect(await resolveStatic(dir, '/')).toEqual({ kind: 'fallback' })
    expect(await resolveStatic(dir, '/assets')).toEqual({ kind: 'fallback' })
    expect(await resolveStatic(dir, '/sessions/123')).toEqual({ kind: 'fallback' })
    expect(await resolveStatic(dir, '/secret.txt')).toEqual({ kind: 'fallback' })

    expect(await resolveStatic(dir, '/../secret.txt')).toEqual({ kind: 'error', status: 404 })
    expect(await resolveStatic(dir, '/..%2fsecret.txt')).toEqual({ kind: 'error', status: 404 })
    expect(await resolveStatic(dir, '/assets/../../secret.txt')).toEqual({ kind: 'error', status: 404 })
    const absolute = `/${path.join(tmp.dir, 'secret.txt').split(path.sep).join('/')}`
    expect((await resolveStatic(dir, absolute)).kind).not.toBe('file')
    expect(await resolveStatic(dir, '/..%5csecret.txt')).toEqual({ kind: 'error', status: 400 })
    expect(await resolveStatic(dir, '/index.html%00')).toEqual({ kind: 'error', status: 400 })
    expect(await resolveStatic(dir, '/%E0%A4%A')).toEqual({ kind: 'error', status: 400 })
  })
})

describe('pick-folder', { timeout: 60_000 }, () => {
  it('GET says whether a folder dialog is available', async () => {
    const s = await start()
    expect((await s.api('GET', '/api/pick-folder')).body).toEqual({ available: true })
    s.picker.availableResult = false
    expect((await s.api('GET', '/api/pick-folder')).body).toEqual({ available: false })
  })

  it('POST opens the dialog from the given folder and returns the pick', async () => {
    const s = await start()
    s.picker.next = async () => ({ path: 'D:\\y' })
    const res = await s.api('POST', '/api/pick-folder', { start: 'D:\\x' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ path: 'D:\\y' })
    expect(s.picker.calls).toEqual(['D:\\x'])
  })

  it('POST with no body: a cancel', async () => {
    const s = await start()
    const res = await s.api('POST', '/api/pick-folder')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ cancelled: true })
    expect(s.picker.calls).toEqual([undefined])
  })

  it('a dialog already open: 409', async () => {
    const s = await start()
    s.picker.next = async () => { throw new PickerBusy() }
    const res = await s.api('POST', '/api/pick-folder', {})
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('A folder dialog is already open.')
  })

  it('no dialog tool: 501 saying what to install', async () => {
    const s = await start()
    s.picker.next = async () => { throw new PickerUnavailable() }
    const res = await s.api('POST', '/api/pick-folder', {})
    expect(res.status).toBe(501)
    expect(res.body.error).toBe('Install zenity or kdialog to browse for folders.')
  })

  it('needs the token', async () => {
    const s = await start()
    const res = await fetch(`${s.base}/api/pick-folder`, { method: 'POST' })
    expect(res.status).toBe(401)
    expect(s.picker.calls).toEqual([])
  })

  it('closing the dialog ends a waiting pick as a cancel, and a new pick then works rather than 409', async () => {
    const s = await start()
    s.picker.next = () => new Promise(() => {}) // the person never answers
    const waiting = s.api('POST', '/api/pick-folder', {})
    await waitFor(() => s.picker.calls.length === 1, 'the dialog to open')
    const closed = await s.api('POST', '/api/pick-folder/close')
    expect(closed.status).toBe(200)
    expect(s.picker.closes).toBe(1)
    const ended = await waiting
    expect(ended.status).toBe(200)
    expect(ended.body).toEqual({ cancelled: true })
    s.picker.next = async () => ({ path: 'D:\\z' })
    const again = await s.api('POST', '/api/pick-folder', {})
    expect(again.status).toBe(200)
    expect(again.body).toEqual({ path: 'D:\\z' })
  })

  it('closing with no dialog open is fine', async () => {
    const s = await start()
    expect((await s.api('POST', '/api/pick-folder/close')).status).toBe(200)
  })

  it('closing needs the token', async () => {
    const s = await start()
    const res = await fetch(`${s.base}/api/pick-folder/close`, { method: 'POST' })
    expect(res.status).toBe(401)
    expect(s.picker.closes).toBe(0)
  })
})

describe('plugin routes', { timeout: 60_000 }, () => {
  const html = (text: string) => ({ path: 'index.html', base64: Buffer.from(text).toString('base64') })
  const manifest = { name: 'Notes', description: 'd', abilities: ['data' as const], commands: {} }

  async function makePlugin(s: TestServer): Promise<string> {
    const res = await s.api('POST', '/api/plugins', { name: 'Notes', description: 'd' })
    expect(res.status).toBe(200)
    return (res.body as { id: string }).id
  }
  const workPath = (s: TestServer, id: string, ...rest: string[]) => path.join(s.home, 'plugins', id, 'work', ...rest)

  it('creates a plugin, answers its summary and broadcasts the list', async () => {
    const s = await start()
    const sse = await s.events()
    await sse.next(is('snapshot'), 'snapshot')
    const res = await s.api('POST', '/api/plugins', { name: 'Notes', description: 'd' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Notes', description: 'd', currentVersion: null, work: null })
    const event = await sse.next(is('plugins'), 'plugins event')
    expect(event.plugins.map((p) => p.id)).toEqual([res.body.id])
    expect((await s.api('POST', '/api/plugins', { description: 'x' })).status).toBe(400)
  })

  it('needs the token', async () => {
    const s = await start()
    expect((await fetch(`${s.base}/api/plugins`, { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await fetch(`${s.base}/api/plugins/x/versions`)).status).toBe(401)
  })

  it('answers 404 for an unknown plugin on every route', async () => {
    const s = await start()
    const gets = ['/api/plugins/nope/files', '/api/plugins/nope/versions']
    for (const r of gets) expect((await s.api('GET', r)).status, r).toBe(404)
    const posts: Array<[string, unknown]> = [
      ['/api/plugins/nope/call', { projectId: 'p', source: 'version', call: { op: 'data.get', key: 'k' } }],
      ['/api/plugins/nope/gates', { ability: 'data', action: 'ask' }],
      ['/api/plugins/nope/rollback', { version: 1 }],
      ['/api/plugins/nope/seen', {}],
      ['/api/plugins/nope/release', {}],
      ['/api/plugins/nope/watch', {}],
      ['/api/plugins/nope/unwatch', {}],
    ]
    for (const [r, body] of posts) expect((await s.api('POST', r, body)).status, r).toBe(404)
  })

  it('reads a saved version or the work folder, and lists versions', async () => {
    const s = await start()
    const id = await makePlugin(s)
    expect((await s.api('GET', `/api/plugins/${id}/files`)).status).toBe(404) // nothing saved yet
    s.pluginStore.saveVersion(id, manifest, [html('one')], 'first')
    s.pluginStore.saveVersion(id, manifest, [html('two')], 'second')

    const current = await s.api('GET', `/api/plugins/${id}/files?source=version`)
    expect(current.body).toEqual({ manifest, files: [html('two')], version: 2 })
    const older = await s.api('GET', `/api/plugins/${id}/files?source=version&version=1`)
    expect(older.body).toEqual({ manifest, files: [html('one')], version: 1 })
    expect((await s.api('GET', `/api/plugins/${id}/files?version=9`)).status).toBe(404)
    expect((await s.api('GET', `/api/plugins/${id}/files?version=10`)).status).toBe(404) // two digits are a version, not a 400
    expect((await s.api('GET', `/api/plugins/${id}/files?source=elsewhere`)).status).toBe(400)

    const versions = await s.api('GET', `/api/plugins/${id}/versions`)
    expect((versions.body as Array<{ number: number; note: string }>).map((v) => [v.number, v.note])).toEqual([[2, 'second'], [1, 'first']])

    await fs.mkdir(workPath(s, id), { recursive: true })
    await fs.writeFile(workPath(s, id, 'index.html'), 'draft')
    await fs.writeFile(workPath(s, id, 'sennit-plugin.json'), JSON.stringify(manifest))
    const work = await s.api('GET', `/api/plugins/${id}/files?source=work`)
    expect(work.status).toBe(200)
    expect(work.body).toMatchObject({ manifest, version: null })
    expect(work.body.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'sennit-plugin.json'])

    await fs.rm(workPath(s, id, 'index.html'))
    const broken = await s.api('GET', `/api/plugins/${id}/files?source=work`)
    expect(broken.status).toBe(409)
    expect(broken.body.problems).toEqual(['index.html is missing'])
  })

  it('carries out a call, and answers a work folder with problems as an error', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    s.pluginStore.saveVersion(id, manifest, [html('x')], 'v1')
    s.pluginStore.setGate(id, 'data', 'allow', 'default') // as save_plugin stores it; a missing row would ask
    const { headers } = await s.openPage(id, project.id)
    const call = (c: unknown, source = 'version') => s.api('POST', `/api/plugins/${id}/call`, { projectId: project.id, source, call: c }, headers)
    expect((await call({ op: 'data.set', key: 'k', value: { a: 1 } })).body).toEqual({ ok: true, result: null })
    expect((await call({ op: 'data.get', key: 'k' })).body).toEqual({ ok: true, result: { a: 1 } })
    expect((await call({ op: 'session.send', text: 'x' })).body).toEqual({ ok: false, error: 'not available yet' })

    const work = await call({ op: 'data.get', key: 'k' }, 'work') // the folder is empty
    expect(work.status).toBe(200)
    expect(work.body).toEqual({ ok: false, error: 'the work folder has no valid sennit-plugin.json' })
    expect((await call({ op: 'data.get' })).status).toBe(400)
    expect((await s.api('POST', `/api/plugins/${id}/call`, { projectId: project.id, source: 'frame', call: {} }, headers)).status).toBe(400)
  })

  it('accepts writes, deletes and runs, and refuses a write with no usable content', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    const writer = { ...manifest, abilities: ['files.write' as const, 'commands' as const], commands: { hi: ['node', '-v'] } }
    s.pluginStore.saveVersion(id, writer, [html('x')], 'v1')
    s.pluginStore.setGate(id, 'files.write', 'allow', 'person')
    s.pluginStore.setGate(id, 'commands', 'block', 'person')
    const { headers } = await s.openPage(id, project.id)
    const call = (c: unknown) => s.api('POST', `/api/plugins/${id}/call`, { projectId: project.id, source: 'version', call: c }, headers)

    expect((await call({ op: 'files.write', path: 'a/b.txt', content: 'hi' })).body).toEqual({ ok: true, result: null })
    expect(await fs.readFile(path.join(project.path, 'a', 'b.txt'), 'utf8')).toBe('hi')
    const bytes = Buffer.from([0, 255]).toString('base64')
    expect((await call({ op: 'files.write', path: 'a/c.bin', content: { base64: bytes } })).body).toEqual({ ok: true, result: null })
    expect(await fs.readFile(path.join(project.path, 'a', 'c.bin'))).toEqual(Buffer.from([0, 255]))
    expect((await call({ op: 'files.remove', path: 'a/b.txt' })).body).toEqual({ ok: true, result: null })
    expect((await call({ op: 'run', command: 'hi' })).body).toEqual({ ok: false, error: 'blocked by your setting for commands' })

    for (const bad of [{ op: 'files.write', path: 'x' }, { op: 'files.write', path: 'x', content: 1 }, { op: 'files.write', path: 'x', content: { text: 'x' } }, { op: 'files.remove' }, { op: 'run' }]) {
      expect((await call(bad)).status, JSON.stringify(bad)).toBe(400)
    }
  })

  it('answers a call that rejects as an error with status 200, never a 500', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    const { headers } = await s.openPage(id, project.id)
    s.app.pluginAbilities.call = async () => { throw new Error('EACCES: permission denied') }
    const res = await s.api('POST', `/api/plugins/${id}/call`, { projectId: project.id, source: 'version', call: { op: 'files.read', path: 'a' } }, headers)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: false, error: 'cannot complete: EACCES: permission denied' })
  })

  it('stores a gate by the person, and clears the seen flag and the holder, each with a plugins broadcast', async () => {
    const s = await start()
    const sse = await s.events()
    const id = await makePlugin(s)
    s.pluginStore.saveVersion(id, manifest, [html('one')], 'first')
    s.pluginStore.setWork(id, { holderSessionId: 'sess', baseVersion: 1 })
    s.pluginStore.markAbilitiesChanged(id, true)
    const latest = async (pred: (p: { gates: Record<string, string>; abilitiesChanged: boolean; work: unknown }) => boolean, what: string) =>
      sse.next((e): e is Of<'plugins'> => e.type === 'plugins' && pred(e.plugins[0] as never), what)

    expect((await s.api('POST', `/api/plugins/${id}/gates`, { ability: 'data', action: 'block' })).status).toBe(200)
    expect(s.pluginStore.gate(id, 'data')).toBe('block')
    await latest((p) => p.gates.data === 'block', 'gate broadcast')
    expect((await s.api('POST', `/api/plugins/${id}/gates`, { ability: 'bogus', action: 'block' })).status).toBe(400)
    expect((await s.api('POST', `/api/plugins/${id}/gates`, { ability: 'data', action: 'maybe' })).status).toBe(400)

    expect((await s.api('POST', `/api/plugins/${id}/seen`)).status).toBe(200)
    expect(s.pluginStore.get(id)?.abilitiesChanged).toBe(false)
    await latest((p) => !p.abilitiesChanged, 'seen broadcast')

    expect((await s.api('POST', `/api/plugins/${id}/release`)).status).toBe(200)
    expect(s.pluginStore.get(id)?.work).toBeNull()
    expect(s.pluginStore.workBase(id)).toBe(1) // the work folder's edits still start from version 1
    await latest((p) => p.work === null, 'release broadcast')
  })

  it('rolls back to a saved version, and refuses one that does not exist', async () => {
    const s = await start()
    const id = await makePlugin(s)
    s.pluginStore.saveVersion(id, manifest, [html('one')], 'first')
    s.pluginStore.saveVersion(id, manifest, [html('two')], 'second')
    expect((await s.api('POST', `/api/plugins/${id}/rollback`, { version: 1 })).status).toBe(200)
    expect(s.pluginStore.get(id)?.currentVersion).toBe(1)
    expect((await s.api('POST', `/api/plugins/${id}/rollback`, { version: 7 })).status).toBe(404)
    expect((await s.api('POST', `/api/plugins/${id}/rollback`, { version: 'one' })).status).toBe(400)
  })

  it('answers a plugin ask once, and 409 when it is gone', async () => {
    const s = await start()
    const pending = s.pluginAsks.ask({
      pluginId: 'p',
      projectId: 'pr',
      pluginName: 'Notes',
      ability: 'files.read',
      what: 'read a',
      detail: null,
      allowAlways: true,
    })
    const [ask] = s.pluginAsks.list()
    expect((await s.api('POST', `/api/plugin-asks/${ask.id}/answer`, { allow: true, always: false })).status).toBe(200)
    await expect(pending).resolves.toEqual({ allow: true, always: false })
    expect((await s.api('POST', `/api/plugin-asks/${ask.id}/answer`, { allow: true })).status).toBe(409)
    expect((await s.api('POST', '/api/plugin-asks/nope/answer', { allow: 'yes' })).status).toBe(400)
  })

  it('refuses always on an ask that does not offer it with 400, and keeps the ask open', async () => {
    const s = await start()
    const pending = s.pluginAsks.ask({
      pluginId: 'p',
      projectId: 'pr',
      pluginName: 'Notes',
      ability: 'files.write',
      what: 'write .husky/pre-commit',
      detail: 'This file runs when you commit.',
      allowAlways: false,
    })
    const [ask] = s.pluginAsks.list()
    const refused = await s.api('POST', `/api/plugin-asks/${ask.id}/answer`, { allow: true, always: true })
    expect(refused.status).toBe(400)
    expect(refused.body).toEqual({ error: "This ask can't be always allowed." })
    expect(s.pluginAsks.list().map((a) => a.id)).toEqual([ask.id])
    expect((await s.api('POST', `/api/plugin-asks/${ask.id}/answer`, { allow: true, always: false })).status).toBe(200)
    await expect(pending).resolves.toEqual({ allow: true, always: false })
  })

  it('withdraws the ask of a call whose request the page abandons', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    const { page, reader: sse } = await s.openPage(id, project.id)
    s.pluginStore.saveVersion(id, manifest, [html('x')], 'v1')
    s.pluginStore.setGate(id, 'data', 'ask', 'person')
    const abort = new AbortController()
    const call = fetch(`${s.base}/api/plugins/${id}/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sennit-token': TOKEN, 'x-sennit-page': page },
      body: JSON.stringify({ projectId: project.id, source: 'version', call: { op: 'data.get', key: 'k' } }),
      signal: abort.signal,
    }).catch(() => 'aborted')
    const opened = await sse.next(is('plugin.ask.opened'), 'ask opened')
    abort.abort()
    expect(await call).toBe('aborted')
    await sse.next(is('plugin.ask.closed', (e) => e.id === opened.ask.id), 'ask withdrawn')
    expect(s.pluginAsks.list()).toEqual([])
    expect((await s.api('POST', `/api/plugin-asks/${opened.ask.id}/answer`, { allow: true, always: true })).status).toBe(409)
    expect(s.pluginStore.gate(id, 'data')).toBe('ask')
  })

  it('takes the plugin a page has open only from a page with a live stream, and 400 without a page id', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    const open = { open: { pluginId: id, projectId: project.id, besideSessionId: null } }
    expect((await s.api('POST', '/api/page/plugin', open)).status).toBe(400)
    expect((await s.api('POST', '/api/page/plugin', open, { 'x-sennit-page': 'short' })).status).toBe(400)
    const noStream = await s.api('POST', '/api/page/plugin', open, { 'x-sennit-page': 'page-without-stream' })
    expect(noStream.status).toBe(409)
    expect(noStream.body).toEqual({ error: 'This page has no live connection.' })

    const page = 'page-with-a-stream'
    await s.events(page)
    const headers = { 'x-sennit-page': page }
    expect((await s.api('POST', '/api/page/plugin', { open: { pluginId: 'nope', projectId: project.id, besideSessionId: null } }, headers)).status).toBe(404)
    expect((await s.api('POST', '/api/page/plugin', { open: { pluginId: id, projectId: 'nope', besideSessionId: null } }, headers)).status).toBe(404)
    expect((await s.api('POST', '/api/page/plugin', open, headers)).status).toBe(200)
    expect(s.app.openPlugins.openIn(page)).toEqual(open.open)
    expect((await s.api('POST', '/api/page/plugin', { open: null }, headers)).status).toBe(200)
    expect(s.app.openPlugins.openIn(page)).toBeUndefined()
  })

  it('refuses a call from a page that does not have that plugin open in that project', async () => {
    const s = await start()
    const project = await addProject(s)
    const other = await addProject(s, await fs.mkdtemp(path.join(s.home, 'other-')))
    const id = await makePlugin(s)
    const otherId = await makePlugin(s)
    const body = { projectId: project.id, source: 'version', call: { op: 'data.get', key: 'k' } }
    const refused = { ok: false, error: 'the plugin is not open in this page' }
    const call = (headers?: Record<string, string>) => s.api('POST', `/api/plugins/${id}/call`, body, headers)

    expect((await call()).body).toEqual(refused)
    const { page, headers } = await s.openPage(id, other.id)
    expect((await call(headers)).body).toEqual(refused) // another project
    await s.api('POST', '/api/page/plugin', { open: { pluginId: otherId, projectId: project.id, besideSessionId: null } }, headers)
    expect((await call(headers)).body).toEqual(refused) // another plugin
    await s.api('POST', '/api/page/plugin', { open: null }, headers)
    expect((await call(headers)).body).toEqual(refused) // nothing open
    expect((await call({ 'x-sennit-page': 'not-announced-page' })).body).toEqual(refused)
    expect(page).toBeTruthy()
  })

  it('forgets the plugin a page has open when its last stream closes', async () => {
    const s = await start()
    const project = await addProject(s)
    const id = await makePlugin(s)
    const { page, reader } = await s.openPage(id, project.id)
    const second = await s.events(page) // a reconnect overlapping the first stream
    reader.close()
    second.close()
    await waitFor(() => s.app.openPlugins.openIn(page) === undefined, 'the page is forgotten')
  })

  it('starts and stops watching the work folder', async () => {
    const s = await start()
    const id = await makePlugin(s)
    expect((await s.api('POST', `/api/plugins/${id}/watch`)).status).toBe(200)
    expect((await s.api('POST', `/api/plugins/${id}/unwatch`)).status).toBe(200)
    expect(s.pluginWork.calls).toEqual([`watch ${id}`, `unwatch ${id}`])
  })
})
