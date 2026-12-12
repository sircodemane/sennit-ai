import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectInfo, ServerEvent, Settings } from '../shared/types.ts'
import { DEFAULT_WORKFLOW_GATES } from '../shared/workflow.ts'
import type { DiffFile, FeatureView, SessionKind, TaskRequestAsk, TaskReviewGate, WorkflowGates } from '../shared/workflow.ts'
import { createSennit } from '../server/app.ts'
import type { Sennit } from '../server/app.ts'
import { fakeLaunch, readTranscript, tmpHome } from './helpers.ts'
import { SseReader } from './http-harness.ts'
import { waitFor } from './wait.ts'

const run = promisify(execFile)
const TOKEN = 'e2e-workflow-token'
const SCENARIOS = path.resolve(import.meta.dirname, 'scenarios')

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd })).stdout.trim()

/**
 * The value of a scenario's `$ENV:` name for a session of `feature`, read from the features as they are when it
 * launches (`features`). `requestsTo` is the title of the feature its task requests go to.
 */
function envValue(name: string, feature: FeatureView, requestsTo: string | undefined, features: FeatureView[]): string {
  if (name === 'FAKE_TARGET_FEATURE') {
    const target = requestsTo === undefined ? undefined : features.find((f) => f.title === requestsTo)
    if (!target) throw new Error(`${feature.title} has no feature to request a task from (requestsTo: ${requestsTo}).`)
    return target.id
  }
  if (name === 'FAKE_REQUEST_MESSAGE') {
    // The assessor was handed its batch when it started: the request's message is in it, and its card names it.
    const batch = feature.assessor?.messageIds ?? []
    const ask = (feature.asks ?? []).find((k): k is TaskRequestAsk => k.kind === 'task_request' && batch.includes(k.messageId))
    if (!ask) throw new Error(`${feature.title}'s assessor has no task request in its batch (${JSON.stringify(batch)}).`)
    return String(ask.messageId)
  }
  throw new Error(`The test has no value for $ENV:${name}.`)
}

/** The names a scenario reads with `"$ENV:NAME"`. */
async function envNames(scenario: string): Promise<string[]> {
  const text = await fs.readFile(path.join(SCENARIOS, scenario), 'utf8')
  return [...new Set([...text.matchAll(/"\$ENV:([A-Za-z_][A-Za-z0-9_]*)"/g)].map((m) => m[1]!))]
}

/**
 * The scenarios each feature's sessions run: by feature title, then by session kind, each kind's in the order its
 * sessions start. `requestsTo` names the feature (by title) this feature's implementers ask for a task.
 */
type Plan = Record<string, Partial<Record<SessionKind, string[]>> & { requestsTo?: string }>

/**
 * A project repo and a Sennit whose sessions run the scenarios `plan` gives them, with the gates set. A scenario's
 * `$ENV:` names are filled from the features at launch: FAKE_TARGET_FEATURE is the id of the feature `requestsTo`
 * names, FAKE_REQUEST_MESSAGE the task request in the assessor's batch.
 */
async function startSennit(plan: Plan, gates: Partial<WorkflowGates>) {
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

  const left = structuredClone(plan)
  /** The scenarios no session has run yet, as `title/kind: scenario`. */
  const unused = (): string[] => Object.entries(left).flatMap(([title, kinds]) =>
    Object.entries(kinds).flatMap(([kind, list]) => (Array.isArray(list) ? list.map((sc) => `${title}/${kind}: ${sc}`) : [])))
  /** The transcript of each session, by scenario name (the latest, when a scenario runs more than once). */
  const transcripts = new Map<string, string>()
  const transcriptFiles: string[] = []
  cleanups.push(() => Promise.all(transcriptFiles.map((t) => fs.rm(t, { force: true }))))
  const sennit: Sennit = await createSennit({
    home,
    port: 0,
    token: TOKEN,
    staticDir: null,
    claudeCommand: async (meta) => {
      const wf = meta?.workflow
      if (!wf) throw new Error('This test runs workflow sessions only.')
      const feature = sennit.runner.get(wf.featureId)
      if (!feature) throw new Error(`No feature ${wf.featureId} for a ${wf.kind} session.`)
      const scenario = left[feature.title]?.[wf.kind]?.shift()
      if (!scenario) throw new Error(`The test has no ${wf.kind} scenario left for ${feature.title}.`)
      const vars: Record<string, string> = {}
      for (const name of await envNames(scenario)) vars[name] = envValue(name, feature, plan[feature.title]?.requestsTo, sennit.runner.list())
      const fake = fakeLaunch(scenario, vars)
      transcripts.set(scenario, fake.transcript)
      transcriptFiles.push(fake.transcript)
      return fake
    },
    resolveClaude: async () => ({ command: 'fake-claude', version: '2.1.337' }),
    readClaudeInfo: false, // only sessions launch: each takes its feature's scenario for its kind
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

  return { sennit, projectDir, api, ok, reader, unused, transcripts, createFeature, expectProjectUntouched }
}

/** One feature, "Add a", created with its spec saved; its sessions run `scenarios`. */
async function startFeature(scenarios: Plan[string], taskReview: TaskReviewGate) {
  const s = await startSennit({ 'Add a': scenarios }, { taskReview })
  const id = await s.createFeature('Add a', 'a.txt')
  return { ...s, id, expectProjectUntouched: (lastCommit: string) => s.expectProjectUntouched('sennit/add-a', lastCommit) }
}

describe('end to end: a feature', () => {
  it('goes from requirements to a finished task with the fake Claude, and leaves the project folder alone', async () => {
    const { sennit, id, ok, reader, unused, expectProjectUntouched } = await startFeature({
      requirements: ['wf-requirements.json'], planning: ['wf-planning.json'], implementer: ['wf-implementer.json'],
    }, 'human')

    // Plan it: the planner saves one task, the plan review gate is auto, so the clone is made and t1 runs.
    await ok('POST', `/api/features/${id}/act`, { type: 'plan_it' })
    await reader.feature(id, (f) => f.phase === 'running', 'phase running')
    const review = await reader.feature(id, (f) => f.tasks.find((t) => t.id === 't1')?.status === 'your_review', 'task t1 in your review')
    const t1 = review.tasks.find((t) => t.id === 't1')!
    expect(t1.summary).toBe('Added a.txt and committed it.')
    const clone = review.clone!
    expect(clone.branch).toBe('sennit/add-a')

    const diff = await ok<DiffFile[]>('GET', `/api/features/${id}/tasks/t1/diff`)
    expect(JSON.stringify(diff)).toContain('a.txt')
    expect(await fs.readFile(path.join(clone.sessionCwd, 'a.txt'), 'utf8')).toBe('a')

    await ok('POST', `/api/features/${id}/act`, { type: 'approve', taskId: 't1' })
    const done = await reader.feature(id, (f) => f.phase === 'done', 'phase done')
    expect(done.tasks[0]).toMatchObject({ id: 't1', status: 'approved' })
    expect(unused()).toEqual([])
    await expectProjectUntouched('add a')

    await sennit.shutdown()
  }, 60_000)

  it('runs an agent review that finds an issue, a fixer, then a clean re-review', async () => {
    const { sennit, id, ok, reader, unused, transcripts, expectProjectUntouched } = await startFeature({
      requirements: ['wf-requirements.json'], planning: ['wf-planning.json'], implementer: ['wf-implementer.json'],
      reviewer: ['wf-reviewer-issues.json', 'wf-reviewer-clean.json'], fixer: ['wf-fixer.json'],
    }, 'agent')

    await ok('POST', `/api/features/${id}/act`, { type: 'plan_it' })
    const done = await reader.feature(id, (f) => f.phase === 'done', 'phase done')
    const t1 = done.tasks.find((t) => t.id === 't1')!
    expect(t1).toMatchObject({ status: 'approved', round: 2, summary: 'a.txt is fixed.' })
    expect(t1.needsYou).toBeUndefined()
    expect(t1.sessions.map((s) => s.kind)).toEqual(['implementer', 'reviewer', 'fixer', 'reviewer'])
    expect(t1.reviews).toMatchObject([{ round: 1, result: 'issues', important: 1 }, { round: 2, result: 'clean', important: 0 }])
    expect(unused()).toEqual([])

    // The fixer's first message carried the reviewer's issue.
    const fixerFrames = await readTranscript(transcripts.get('wf-fixer.json')!)
    expect(JSON.stringify(fixerFrames.filter((f) => f.type === 'user'))).toContain('a.txt must say a fixed.')

    const reviews = await ok<{ round: number; result: string }[]>('GET', `/api/features/${id}/tasks/t1/reviews`)
    expect(reviews.map((r) => [r.round, r.result])).toEqual([[1, 'issues'], [2, 'clean']])
    const clone = done.clone!
    expect(await fs.readFile(path.join(clone.sessionCwd, 'a.txt'), 'utf8')).toBe('a fixed')
    await expectProjectUntouched('fix a')

    await sennit.shutdown()
  }, 60_000)
})

describe('end to end: two features', () => {
  it('one requests a task from the other, which adds it, and the first resumes once it is approved', async () => {
    // Each feature's sessions of one kind start one after another, so each kind takes its scenarios in this order.
    const { sennit, ok, reader, unused, transcripts, createFeature, expectProjectUntouched } = await startSennit({
      // Up: task 1, its assessor sizing Down's request, then the requested task.
      'Add a': {
        requirements: ['wf-requirements.json'], planning: ['wf-planning.json'], assessor: ['wf-assessor-size.json'],
        implementer: ['wf-implementer.json', 'wf-implementer-requested.json'], reviewer: ['wf-reviewer-clean.json', 'wf-reviewer-clean.json'],
      },
      // Down asks Up for c.txt, then picks its task up again once Up has added it.
      'Add b': {
        requestsTo: 'Add a',
        requirements: ['wf-requirements-b.json'], planning: ['wf-planning-b.json'],
        implementer: ['wf-implementer-request.json', 'wf-implementer-resume.json'], reviewer: ['wf-reviewer-clean.json'],
      },
    }, { taskReview: 'agent', taskRequests: 'ask', absorbChanges: 'auto' })

    // Up: requirements, one task, an implementer and a clean review; done and pushed.
    const up = await createFeature('Add a', 'a.txt')
    await ok('POST', `/api/features/${up}/act`, { type: 'plan_it' })
    await reader.feature(up, (f) => f.phase === 'done', 'Add a done')
    await expectProjectUntouched('sennit/add-a', 'add a')

    // Down, in the same repo: its implementer asks Up for c.txt, then finishes for now; its task waits on the request.
    const down = await createFeature('Add b', 'b.txt')
    await ok('POST', `/api/features/${down}/act`, { type: 'plan_it' })
    const parked = await reader.feature(down, (f) => f.tasks[0]?.parked === 'implementer' && f.tasks[0].status === 'blocked', 'Add b parked')
    expect(parked.tasks[0]!.requested).toMatchObject([{ featureId: up, title: 'Add c.txt', state: 'pending' }])

    // Up gets the request as a message and a card; its assessor sizes it small, and the card waits for the person.
    const sized = await reader.feature(
      up,
      (f) => f.asks?.some((k) => k.kind === 'task_request' && k.size === 'small') === true && !f.assessor,
      'the request sized small on Add a',
    )
    const ask = sized.asks!.find((k): k is TaskRequestAsk => k.kind === 'task_request')!
    expect(ask).toMatchObject({
      from: { featureId: down, title: 'Add b' }, task: { title: 'Add c.txt' }, size: 'small', sizeNote: 'One small file.',
    })

    // Accepting adds the task: Up reopens, implements it, and is approved again.
    await ok('POST', `/api/features/${up}/act`, { type: 'answer_ask', askId: ask.id, answer: 'accept' })
    const upDone = await reader.feature(
      up,
      (f) => f.phase === 'done' && f.tasks.length === 2 && f.tasks.every((t) => t.status === 'approved'),
      'Add a done again',
    )
    const requested = upDone.tasks.find((t) => t.id !== 't1')!
    expect(requested).toMatchObject({ title: 'Add c.txt', requestedBy: { featureId: down, title: 'Add b' } })
    expect(upDone.asks ?? []).toEqual([])
    await expectProjectUntouched('sennit/add-a', 'add c')

    // Down's task stacks Up's work, and a new implementer picks it up and finishes it.
    const downDone = await reader.feature(down, (f) => f.phase === 'done', 'Add b done')
    const t1 = downDone.tasks[0]!
    expect(t1).toMatchObject({ status: 'approved', summary: 'Added b.txt on top of c.txt.' })
    expect(t1.dependsOn).toEqual([`${up}/${requested.id}`])
    expect(t1.links).toMatchObject([{ mode: 'stack', upstreamBranch: 'sennit/add-a' }])
    expect(t1.sessions.map((s) => s.kind)).toEqual(['implementer', 'implementer', 'reviewer'])
    const resumed = await readTranscript(transcripts.get('wf-implementer-resume.json')!)
    const firstMessage = JSON.stringify(resumed.filter((f) => f.type === 'user'))
    expect(firstMessage).toContain('Picking up')
    expect(firstMessage).toContain('Waiting on Add a for c.txt.')
    const downClone = downDone.clone!
    for (const [file, text] of [['a.txt', 'a'], ['c.txt', 'c'], ['b.txt', 'b']]) {
      expect(await fs.readFile(path.join(downClone.sessionCwd, file!), 'utf8')).toBe(text)
    }
    await expectProjectUntouched('sennit/add-b', 'add b')
    expect(unused()).toEqual([])

    await sennit.shutdown()
  }, 120_000)
})
