import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectInfo, ServerEvent, Settings } from '../shared/types.ts'
import type { DiffFile, FeatureView, TaskReviewGate } from '../shared/workflow.ts'
import { createSennit } from '../server/app.ts'
import type { Sennit } from '../server/app.ts'
import { fakeLaunch, readTranscript, tmpHome } from './helpers.ts'
import { SseReader, waitFor } from './http-harness.ts'

const run = promisify(execFile)
const TOKEN = 'e2e-workflow-token'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd })).stdout.trim()

type Updated = Extract<ServerEvent, { type: 'feature.updated' }>
const featureUpdate = (id: string, pred: (f: FeatureView) => boolean) => (e: ServerEvent): e is Updated =>
  e.type === 'feature.updated' && e.feature.id === id && pred(e.feature)

/** A project repo, a Sennit whose sessions run `scenarios` in order, the task review gate set, and the feature created. */
async function startFeature(scenarios: string[], taskReview: TaskReviewGate) {
  const tmp = await tmpHome()
  cleanups.push(tmp.cleanup)
  const root = await fs.realpath(tmp.dir)
  const home = path.join(root, 'home')
  const projectDir = path.join(root, 'project')
  await fs.mkdir(home)
  await fs.mkdir(projectDir)
  await git(projectDir, 'init', '-q', '-b', 'main')
  await git(projectDir, 'config', 'core.autocrlf', 'false')
  await fs.writeFile(path.join(projectDir, 'README.md'), 'project\n')
  await git(projectDir, 'add', '-A')
  await git(projectDir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'initial')
  const headBefore = await git(projectDir, 'rev-parse', 'HEAD')

  const queue = [...scenarios]
  /** The transcript of each session, by scenario name. */
  const transcripts = new Map<string, string>()
  cleanups.push(() => Promise.all([...transcripts.values()].map((t) => fs.rm(t, { force: true }))))
  const sennit: Sennit = await createSennit({
    home,
    port: 0,
    token: TOKEN,
    staticDir: null,
    claudeCommand: async () => {
      const scenario = queue.shift()
      if (!scenario) throw new Error('The test has no scenario left for another session.')
      const fake = fakeLaunch(scenario)
      transcripts.set(scenario, fake.transcript)
      return fake
    },
    resolveClaude: async () => ({ command: 'fake-claude', version: '2.1.337' }),
  })
  cleanups.push(() => sennit.shutdown())

  const base = `http://127.0.0.1:${sennit.port}`
  const api = async <T = unknown>(method: string, route: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'x-sennit-token': TOKEN, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: (await res.json()) as T }
  }
  const ok = async <T = unknown>(method: string, route: string, body?: unknown): Promise<T> => {
    const r = await api<T>(method, route, body)
    expect(r.status, `${method} ${route}: ${JSON.stringify(r.body)}`).toBe(200)
    return r.body
  }

  const opened = await SseReader.open(base, { token: TOKEN })
  expect(opened.status).toBe(200)
  const reader = opened.reader
  cleanups.push(async () => reader.close())
  const snapshot = await reader.next((e): e is Extract<ServerEvent, { type: 'snapshot' }> => e.type === 'snapshot', 'the snapshot')

  const settings: Settings = snapshot.snapshot.settings as Settings
  await ok('POST', '/api/settings', {
    ...settings, workflow: { ...settings.workflow, gates: { planReview: 'auto', taskReview } },
  })

  const project = await ok<ProjectInfo>('POST', '/api/projects', { path: projectDir })
  const created = await ok<FeatureView>('POST', `/api/projects/${project.id}/features`, { title: 'Add a', start: 'Add a file a.txt.' })
  const id = created.id
  expect(created.phase).toBe('requirements')

  // The requirements session saves its spec.
  const spec = await waitFor(async () => {
    const r = await api<{ version: number; markdown: string }>('GET', `/api/features/${id}/spec`)
    return r.status === 200 && r.body
  }, 'the saved spec')
  expect(spec.version).toBe(1)
  expect(spec.markdown).toContain('a.txt')

  /** The work lives on Sennit's branch; the project folder is as it was. */
  const expectProjectUntouched = async (lastCommit: string) => {
    expect(await git(projectDir, 'branch', '--list', 'sennit/*')).toContain('sennit/add-a')
    expect(await git(projectDir, 'log', '-1', '--format=%s', 'sennit/add-a')).toBe(lastCommit)
    expect(await git(projectDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(await git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore)
    expect(await git(projectDir, 'status', '--porcelain')).toBe('')
    await expect(fs.access(path.join(projectDir, 'a.txt'))).rejects.toThrow()
  }

  return { sennit, projectDir, id, api, ok, reader, queue, transcripts, expectProjectUntouched }
}

describe('end to end: a feature', () => {
  it('goes from requirements to a finished task with the fake Claude, and leaves the project folder alone', async () => {
    const { sennit, projectDir, id, ok, reader, queue, expectProjectUntouched } =
      await startFeature(['wf-requirements.json', 'wf-planning.json', 'wf-implementer.json'], 'human')

    // Plan it: the planner saves one task, the plan review gate is auto, so the worktree is made and t1 runs.
    await ok('POST', `/api/features/${id}/act`, { type: 'plan_it' })
    await reader.next(featureUpdate(id, (f) => f.phase === 'running'), 'phase running')
    const review = await reader.next(
      featureUpdate(id, (f) => f.tasks.find((t) => t.id === 't1')?.status === 'your_review'),
      'task t1 in your review',
    )
    const t1 = review.feature.tasks.find((t) => t.id === 't1')!
    expect(t1.summary).toBe('Added a.txt and committed it.')
    const worktree = review.feature.worktree!
    expect(worktree.branch).toBe('sennit/add-a')

    const diff = await ok<DiffFile[]>('GET', `/api/features/${id}/tasks/t1/diff`)
    expect(JSON.stringify(diff)).toContain('a.txt')
    expect(await fs.readFile(path.join(worktree.sessionCwd, 'a.txt'), 'utf8')).toBe('a')

    await ok('POST', `/api/features/${id}/act`, { type: 'approve', taskId: 't1' })
    const done = await reader.next(featureUpdate(id, (f) => f.phase === 'done'), 'phase done')
    expect(done.feature.tasks[0]).toMatchObject({ id: 't1', status: 'approved' })
    expect(queue).toEqual([])
    await expectProjectUntouched('add a')

    await sennit.shutdown()
    await git(projectDir, 'worktree', 'remove', '--force', worktree.path)
  }, 60_000)

  it('runs an agent review that finds an issue, a fixer, then a clean re-review', async () => {
    const { sennit, projectDir, id, ok, reader, queue, transcripts, expectProjectUntouched } = await startFeature([
      'wf-requirements.json', 'wf-planning.json', 'wf-implementer.json', 'wf-reviewer-issues.json', 'wf-fixer.json', 'wf-reviewer-clean.json',
    ], 'agent')

    await ok('POST', `/api/features/${id}/act`, { type: 'plan_it' })
    const done = await reader.next(featureUpdate(id, (f) => f.phase === 'done'), 'phase done')
    const t1 = done.feature.tasks.find((t) => t.id === 't1')!
    expect(t1).toMatchObject({ status: 'approved', round: 2, summary: 'a.txt is fixed.' })
    expect(t1.needsYou).toBeUndefined()
    expect(t1.sessions.map((s) => s.kind)).toEqual(['implementer', 'reviewer', 'fixer', 'reviewer'])
    expect(t1.reviews).toMatchObject([{ round: 1, result: 'issues', important: 1 }, { round: 2, result: 'clean', important: 0 }])
    expect(queue).toEqual([])

    // The fixer's first message carried the reviewer's issue.
    const fixerFrames = await readTranscript(transcripts.get('wf-fixer.json')!)
    expect(JSON.stringify(fixerFrames.filter((f) => f.type === 'user'))).toContain('a.txt must say a fixed.')

    const reviews = await ok<{ round: number; result: string }[]>('GET', `/api/features/${id}/tasks/t1/reviews`)
    expect(reviews.map((r) => [r.round, r.result])).toEqual([[1, 'issues'], [2, 'clean']])
    const worktree = done.feature.worktree!
    expect(await fs.readFile(path.join(worktree.sessionCwd, 'a.txt'), 'utf8')).toBe('a fixed')
    await expectProjectUntouched('fix a')

    await sennit.shutdown()
    await git(projectDir, 'worktree', 'remove', '--force', worktree.path)
  }, 60_000)
})
