import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectInfo, ServerEvent, Settings } from '../shared/types.ts'
import { DEFAULT_WORKFLOW_GATES } from '../shared/workflow.ts'
import type { DiffFile, FeatureView, TaskRequestAsk, TaskReviewGate, WorkflowGates } from '../shared/workflow.ts'
import { createSennit } from '../server/app.ts'
import type { Sennit } from '../server/app.ts'
import { fakeLaunch, readTranscript, tmpHome } from './helpers.ts'
import { SseReader, waitFor } from './http-harness.ts'

const run = promisify(execFile)
const TOKEN = 'e2e-workflow-token'
const SCENARIOS = path.resolve(import.meta.dirname, 'scenarios')

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd })).stdout.trim()

type Updated = Extract<ServerEvent, { type: 'feature.updated' }>
const featureUpdate = (id: string, pred: (f: FeatureView) => boolean) => (e: ServerEvent): e is Updated =>
  e.type === 'feature.updated' && e.feature.id === id && pred(e.feature)

/** The names a scenario reads with `"$ENV:NAME"`. */
async function envNames(scenario: string): Promise<string[]> {
  const text = await fs.readFile(path.join(SCENARIOS, scenario), 'utf8')
  return [...new Set([...text.matchAll(/"\$ENV:([A-Za-z_][A-Za-z0-9_]*)"/g)].map((m) => m[1]!))]
}

/**
 * A project repo and a Sennit whose sessions run `scenarios` in order, with the gates set. A session whose scenario
 * reads `$ENV:` names starts once the test has put each of them in `vars`.
 */
async function startSennit(scenarios: string[], gates: Partial<WorkflowGates>) {
  const tmp = await tmpHome()
  cleanups.push(tmp.cleanup)
  const root = await fs.realpath(tmp.dir)
  const home = path.join(root, 'home')
  const projectDir = path.join(root, 'project')
  await fs.mkdir(home)
  await fs.mkdir(projectDir)
  await git(projectDir, 'init', '-q', '-b', 'main')
  await git(projectDir, 'config', 'core.autocrlf', 'false')
  await git(projectDir, 'config', 'user.name', 't') // no global identity in tests: the checkout carries its own
  await git(projectDir, 'config', 'user.email', 't@example.invalid')
  await fs.writeFile(path.join(projectDir, 'README.md'), 'project\n')
  await git(projectDir, 'add', '-A')
  await git(projectDir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'initial')
  const headBefore = await git(projectDir, 'rev-parse', 'HEAD')

  const queue = [...scenarios]
  /** Values for the scenarios' `$ENV:` names, filled in by the test. */
  const vars: Record<string, string> = {}
  /** The transcript of each session, by scenario name (the latest, when a scenario runs more than once). */
  const transcripts = new Map<string, string>()
  const transcriptFiles: string[] = []
  cleanups.push(() => Promise.all(transcriptFiles.map((t) => fs.rm(t, { force: true }))))
  const sennit: Sennit = await createSennit({
    home,
    port: 0,
    token: TOKEN,
    staticDir: null,
    claudeCommand: async () => {
      const scenario = queue.shift()
      if (!scenario) throw new Error('The test has no scenario left for another session.')
      const names = await envNames(scenario)
      await waitFor(() => names.every((n) => vars[n] !== undefined), `${names.join(', ')} for ${scenario}`)
      const fake = fakeLaunch(scenario, { ...vars })
      transcripts.set(scenario, fake.transcript)
      transcriptFiles.push(fake.transcript)
      return fake
    },
    resolveClaude: async () => ({ command: 'fake-claude', version: '2.1.337' }),
    readClaudeInfo: false, // each launch takes the next session's scenario
    assessQuietMs: 0,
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
    ...settings,
    workflow: { ...settings.workflow, gates: { ...DEFAULT_WORKFLOW_GATES, planReview: 'auto', pushBack: 'auto', dependencyStart: 'auto', ...gates } },
  })
  const project = await ok<ProjectInfo>('POST', '/api/projects', { path: projectDir })

  /** Creates a feature and waits for its requirements session to save a spec that names `file`. */
  const createFeature = async (title: string, file: string): Promise<string> => {
    const created = await ok<FeatureView>('POST', `/api/projects/${project.id}/features`, { title, start: `Add a file ${file}.` })
    expect(created.phase).toBe('requirements')
    const spec = await waitFor(async () => {
      const r = await api<{ version: number; markdown: string }>('GET', `/api/features/${created.id}/spec`)
      return r.status === 200 && r.body
    }, `the saved spec of ${title}`)
    expect(spec.version).toBe(1)
    expect(spec.markdown).toContain(file)
    return created.id
  }

  /** `branch` was pushed to the project folder at `lastCommit`; the folder's own branch and files are as they were. */
  const expectProjectUntouched = async (branch: string, lastCommit: string) => {
    await waitFor(async () => {
      const subject = await git(projectDir, 'log', '-1', '--format=%s', `refs/heads/${branch}`).catch(() => '')
      return subject === lastCommit
    }, `${branch} pushed at "${lastCommit}"`)
    expect(await git(projectDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(await git(projectDir, 'rev-parse', 'HEAD')).toBe(headBefore)
    expect(await git(projectDir, 'status', '--porcelain')).toBe('')
    expect((await fs.readdir(projectDir)).sort()).toEqual(['.git', 'README.md'])
  }

  return { sennit, projectDir, api, ok, reader, queue, vars, transcripts, createFeature, expectProjectUntouched }
}

/** One feature, "Add a", created with its spec saved. */
async function startFeature(scenarios: string[], taskReview: TaskReviewGate) {
  const s = await startSennit(scenarios, { taskReview })
  const id = await s.createFeature('Add a', 'a.txt')
  return { ...s, id, expectProjectUntouched: (lastCommit: string) => s.expectProjectUntouched('sennit/add-a', lastCommit) }
}

describe('end to end: a feature', () => {
  it('goes from requirements to a finished task with the fake Claude, and leaves the project folder alone', async () => {
    const { sennit, id, ok, reader, queue, expectProjectUntouched } =
      await startFeature(['wf-requirements.json', 'wf-planning.json', 'wf-implementer.json'], 'human')

    // Plan it: the planner saves one task, the plan review gate is auto, so the clone is made and t1 runs.
    await ok('POST', `/api/features/${id}/act`, { type: 'plan_it' })
    await reader.next(featureUpdate(id, (f) => f.phase === 'running'), 'phase running')
    const review = await reader.next(
      featureUpdate(id, (f) => f.tasks.find((t) => t.id === 't1')?.status === 'your_review'),
      'task t1 in your review',
    )
    const t1 = review.feature.tasks.find((t) => t.id === 't1')!
    expect(t1.summary).toBe('Added a.txt and committed it.')
    const clone = review.feature.clone!
    expect(clone.branch).toBe('sennit/add-a')

    const diff = await ok<DiffFile[]>('GET', `/api/features/${id}/tasks/t1/diff`)
    expect(JSON.stringify(diff)).toContain('a.txt')
    expect(await fs.readFile(path.join(clone.sessionCwd, 'a.txt'), 'utf8')).toBe('a')

    await ok('POST', `/api/features/${id}/act`, { type: 'approve', taskId: 't1' })
    const done = await reader.next(featureUpdate(id, (f) => f.phase === 'done'), 'phase done')
    expect(done.feature.tasks[0]).toMatchObject({ id: 't1', status: 'approved' })
    expect(queue).toEqual([])
    await expectProjectUntouched('add a')

    await sennit.shutdown()
  }, 60_000)

  it('runs an agent review that finds an issue, a fixer, then a clean re-review', async () => {
    const { sennit, id, ok, reader, queue, transcripts, expectProjectUntouched } = await startFeature([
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
    const clone = done.feature.clone!
    expect(await fs.readFile(path.join(clone.sessionCwd, 'a.txt'), 'utf8')).toBe('a fixed')
    await expectProjectUntouched('fix a')

    await sennit.shutdown()
  }, 60_000)
})

describe('end to end: two features', () => {
  it('one requests a task from the other, which adds it, and the first resumes once it is approved', async () => {
    // Sessions start one at a time, each after the one before has ended, so they take the scenarios in this order.
    const { sennit, ok, reader, queue, vars, transcripts, createFeature, expectProjectUntouched } = await startSennit([
      'wf-requirements.json', 'wf-planning.json', 'wf-implementer.json', 'wf-reviewer-clean.json', // Up, task 1
      'wf-requirements-b.json', 'wf-planning-b.json', 'wf-implementer-request.json', // Down asks Up for c.txt
      'wf-assessor-size.json', // Up's assessor sizes the request
      'wf-implementer-requested.json', 'wf-reviewer-clean.json', // Up, the requested task
      'wf-implementer-resume.json', 'wf-reviewer-clean.json', // Down picks up its task
    ], { taskReview: 'agent', taskRequests: 'ask', absorbChanges: 'auto' })

    // Up: requirements, one task, an implementer and a clean review; done and pushed.
    const up = await createFeature('Add a', 'a.txt')
    await ok('POST', `/api/features/${up}/act`, { type: 'plan_it' })
    await reader.next(featureUpdate(up, (f) => f.phase === 'done'), 'Add a done')
    await expectProjectUntouched('sennit/add-a', 'add a')

    // Down, in the same repo: its implementer asks Up for c.txt, then finishes for now; its task waits on the request.
    vars.FAKE_TARGET_FEATURE = up
    const down = await createFeature('Add b', 'b.txt')
    await ok('POST', `/api/features/${down}/act`, { type: 'plan_it' })
    const parked = await reader.next(featureUpdate(down, (f) => f.tasks[0]?.parked === 'implementer' && f.tasks[0].status === 'blocked'), 'Add b parked')
    expect(parked.feature.tasks[0]!.requested).toMatchObject([{ featureId: up, title: 'Add c.txt', state: 'pending' }])

    // Up gets the request as a message and a card; its assessor sizes it small, and the card waits for the person.
    const carded = await reader.next(featureUpdate(up, (f) => (f.asks ?? []).some((k) => k.kind === 'task_request')), 'the card on Add a')
    const ask = carded.feature.asks!.find((k): k is TaskRequestAsk => k.kind === 'task_request')!
    expect(ask).toMatchObject({ from: { featureId: down, title: 'Add b' }, task: { title: 'Add c.txt' } })
    expect(carded.feature.inbound.some((m) => m.id === ask.messageId && m.body.kind === 'task_request')).toBe(true)
    vars.FAKE_REQUEST_MESSAGE = String(ask.messageId)
    const sized = await reader.next(
      featureUpdate(up, (f) => f.asks?.some((k) => k.kind === 'task_request' && k.size === 'small') === true && !f.assessor),
      'the request sized small',
    )
    expect(sized.feature.asks!.find((k) => k.id === ask.id)).toMatchObject({ size: 'small', sizeNote: 'One small file.' })

    // Accepting adds the task: Up reopens, implements it, and is approved again.
    await ok('POST', `/api/features/${up}/act`, { type: 'answer_ask', askId: ask.id, answer: 'accept' })
    const upDone = await reader.next(
      featureUpdate(up, (f) => f.phase === 'done' && f.tasks.length === 2 && f.tasks.every((t) => t.status === 'approved')),
      'Add a done again',
    )
    const requested = upDone.feature.tasks.find((t) => t.id !== 't1')!
    expect(requested).toMatchObject({ title: 'Add c.txt', requestedBy: { featureId: down, title: 'Add b' } })
    expect(upDone.feature.asks ?? []).toEqual([])
    await expectProjectUntouched('sennit/add-a', 'add c')

    // Down's task stacks Up's work, and a new implementer picks it up and finishes it.
    const downDone = await reader.next(featureUpdate(down, (f) => f.phase === 'done'), 'Add b done')
    const t1 = downDone.feature.tasks[0]!
    expect(t1).toMatchObject({ status: 'approved', summary: 'Added b.txt on top of c.txt.' })
    expect(t1.dependsOn).toEqual([`${up}/${requested.id}`])
    expect(t1.links).toMatchObject([{ mode: 'stack', upstreamBranch: 'sennit/add-a' }])
    expect(t1.sessions.map((s) => s.kind)).toEqual(['implementer', 'implementer', 'reviewer'])
    const resumed = await readTranscript(transcripts.get('wf-implementer-resume.json')!)
    const firstMessage = JSON.stringify(resumed.filter((f) => f.type === 'user'))
    expect(firstMessage).toContain('Picking up')
    expect(firstMessage).toContain('Waiting on Add a for c.txt.')
    const downClone = downDone.feature.clone!
    for (const [file, text] of [['a.txt', 'a'], ['c.txt', 'c'], ['b.txt', 'b']]) {
      expect(await fs.readFile(path.join(downClone.sessionCwd, file!), 'utf8')).toBe(text)
    }
    await expectProjectUntouched('sennit/add-b', 'add b')
    expect(queue).toEqual([])

    await sennit.shutdown()
  }, 120_000)
})
