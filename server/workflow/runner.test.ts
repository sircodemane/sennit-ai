import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NewSessionRequest, ProjectInfo, SendMode, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
import { featureAttention, type FeatureView, type Task, type TaskLink } from '../../shared/workflow.ts'
import { featureDir, snapshotDir } from '../paths.ts'
import type { Db } from '../db/db.ts'
import { openTestDb } from '../../test/db.ts'
import { named, waitFor } from '../../test/wait.ts'
import { defaultSettings } from '../store/settings.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { git, type GitOps } from './git.ts'
import {
  ASSESSED_REPLY, FINISHED_REPLY, HANDED_TO_PERSON, LINK_LEAK, NOT_LIVE, PARKED_REPLY, REQUESTED_REPLY, RESUME_TEXT, TELL_RUNNING,
} from './machine.ts'
import { FeatureStore } from './store.ts'
import { homeNeedles, landingNotes, WorkflowRunner, type WorkflowSessions } from './runner.ts'

const run = promisify(execFile)
const commitArgs = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q']

class FakeSessions implements WorkflowSessions {
  created: NewSessionRequest[] = []
  sent: [string, string, SendMode][] = []
  interrupted: string[] = []
  removed: string[] = []
  failCreates = 0
  /** While set, create waits for it (holds a start_session effect open). */
  hold: Promise<void> | undefined
  private n = 0
  private all = new Map<string, SessionSummary>()
  private holds: ReturnType<typeof gate>[] = []
  private heldCount = 0

  /** Settles once the `n`th create (counting from 1) to find `hold` set is waiting on it. */
  holding(n: number): Promise<void> {
    return (this.holds[n - 1] ??= gate()).promise
  }

  async create(req: NewSessionRequest): Promise<SessionSummary> {
    this.created.push(req)
    if (this.hold) {
      (this.holds[this.heldCount++] ??= gate()).open()
      await this.hold
    }
    if (this.failCreates > 0) {
      this.failCreates -= 1
      throw new Error('Claude could not start')
    }
    const id = `s${++this.n}`
    const s: SessionSummary = {
      id, projectId: req.projectId, title: req.title ?? '', cwd: req.cwd, model: req.model, permissionMode: req.permissionMode,
      createdAt: '2026-12-08T00:00:00Z', lastActiveAt: '2026-12-08T00:00:00Z', state: 'working', openDecisions: 0, liveTasks: [],
      ...(req.workflow ? { workflow: req.workflow } : {}),
    }
    this.all.set(id, s)
    return s
  }
  send(id: string, text: string, mode: SendMode): string {
    if (!this.all.has(id)) throw new Error(`Unknown session: ${id}`)
    this.sent.push([id, text, mode])
    return `m${this.sent.length}`
  }
  interruptOpts: ({ stopTasks?: boolean } | undefined)[] = []
  async interrupt(id: string, opts?: { stopTasks?: boolean }): Promise<void> {
    this.interrupted.push(id)
    this.interruptOpts.push(opts)
  }
  async remove(id: string): Promise<void> {
    if (!this.all.delete(id)) throw new Error(`Unknown session: ${id}`)
    this.removed.push(id)
  }
  get(id: string): SessionSummary | undefined {
    return this.all.get(id)
  }
}

let repo: string
let repo2: string
let home: string
let db: Db
let dbOpen = false // only a db this test opened is closed (a beforeEach that timed out opened none)
let project: ProjectInfo
let project2: ProjectInfo
/** Projects `projects.get` resolves besides `project` and `project2`; a test may add more. */
let moreProjects: ProjectInfo[]
let settings: Settings
let fake: FakeSessions
let events: ServerEvent[]
let runner: WorkflowRunner
const runners: WorkflowRunner[] = []
const cleanups: (() => Promise<unknown>)[] = []

function depsWith(gitOps: GitOps = git) {
  return {
    home,
    db,
    projects: {
      get: (id: string) => [project, project2, ...moreProjects].find((p) => p.id === id),
      list: () => [project, project2, ...moreProjects],
    },
    settings: () => settings,
    sessions: fake,
    broadcast: (e: ServerEvent) => { events.push(e) },
    git: gitOps,
    assessQuietMs: 0,
  }
}
async function load(gitOps?: GitOps): Promise<WorkflowRunner> {
  const r = await WorkflowRunner.load(depsWith(gitOps))
  runners.push(r)
  return r
}

async function newRepo(prefix: string, o: { identity?: boolean } = {}): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))
  await run('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  await run('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
  if (o.identity !== false) { // tests run with no global identity, so the checkout carries its own
    await run('git', ['config', 'user.name', 't'], { cwd: dir })
    await run('git', ['config', 'user.email', 't@example.invalid'], { cwd: dir })
  }
  await fs.writeFile(path.join(dir, 'readme.txt'), 'hi\n')
  await fs.writeFile(path.join(dir, '.gitignore'), '*.env\n')
  await run('git', ['add', '.'], { cwd: dir })
  await run('git', [...commitArgs, '-m', 'init'], { cwd: dir })
  return dir
}

beforeEach(async () => {
  dbOpen = false
  repo = await newRepo('sennit-runner-repo-')
  repo2 = await newRepo('sennit-runner-repo2-')
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-runner-home-')))
  project = { id: 'p1', name: 'repo', path: repo, gitRoot: repo, branch: 'main' }
  project2 = { id: 'p2', name: 'repo2', path: repo2, gitRoot: repo2, branch: 'main' }
  moreProjects = []
  settings = defaultSettings()
  db = openTestDb()
  dbOpen = true
  fake = new FakeSessions()
  events = []
  runner = await load()
})

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
  for (const r of runners.splice(0)) await r.shutdown()
  if (dbOpen) db.close()
  dbOpen = false
  await fs.rm(home, { recursive: true, force: true })
  await fs.rm(repo, { recursive: true, force: true })
  await fs.rm(repo2, { recursive: true, force: true })
})

function metaOf(id: string): SessionMeta {
  const s = fake.get(id)
  if (!s) throw new Error(`no session ${id}`)
  const { state: _s, openDecisions: _o, liveTasks: _b, ...meta } = s
  return meta
}
function tool(sessionId: string, name: string, args: unknown, r: WorkflowRunner = runner) {
  const launch = r.launchFor(metaOf(sessionId))
  if (!launch) throw new Error(`no launch for ${sessionId}`)
  return launch.tools.call(name, args, { toolUseId: undefined })
}
/** Waits until every runner this test loaded has nothing of its own left to do; a test that times out first names `why`. */
async function settle(why = 'the runners to settle'): Promise<void> {
  await named(Promise.all(runners.map((r) => r.settled())), why)
}
/** Settles, then reads `get`: what the test waits for must hold once the runners have nothing left to do. */
async function afterSettle<T>(get: () => T | undefined | false | null | Promise<T | undefined | false | null>, what: string): Promise<T> {
  await settle(`the runners to settle, for ${what}`)
  const v = await get()
  if (!v) throw new Error(`the runners settled without ${what}`)
  return v
}
const view = (id: string, r: WorkflowRunner = runner): FeatureView => r.get(id)!
async function expectLive(id: string, sessionId: string, r: WorkflowRunner = runner): Promise<void> {
  await settle(`the runners to settle, for ${sessionId} live`)
  expect(view(id, r).live?.sessionId).toBe(sessionId)
}
async function commitIn(dir: string, file: string) {
  await fs.writeFile(path.join(dir, file), `${file}\n`)
  await run('git', ['add', file], { cwd: dir })
  await run('git', [...commitArgs, '-m', `add ${file}`], { cwd: dir })
}
async function currentBranch(dir: string) {
  return (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim()
}
function gate() {
  let open!: () => void
  const promise = new Promise<void>((r) => (open = r))
  return { promise, open }
}
/** A GitOps whose createClone waits for the returned gate; `started` settles once it was called. */
function heldClone() {
  const g = gate()
  const called = gate()
  let creates = 0
  const ops: GitOps = {
    ...git,
    async createClone(o) {
      creates += 1
      called.open()
      await g.promise
      return git.createClone(o)
    },
  }
  return { ops, open: g.open, started: called.promise, creates: () => creates }
}
/**
 * A GitOps whose pushBack calls each wait for their own gate, logging when each starts and ends. `started(i)` settles
 * once call `i` began; `free()` opens every gate, and later calls no longer wait.
 */
function heldPush() {
  const gates: ReturnType<typeof gate>[] = []
  const starts: ReturnType<typeof gate>[] = []
  const nth = (list: ReturnType<typeof gate>[], i: number) => (list[i] ??= gate())
  let calls = 0
  let freed = false
  const log: string[] = []
  const ops: GitOps = {
    ...git,
    async pushBack(o) {
      const i = calls++
      log.push(`start ${o.commit}`)
      nth(starts, i).open()
      if (!freed) await nth(gates, i).promise
      try {
        await git.pushBack(o)
      } finally {
        log.push(`end ${o.commit}`)
      }
    },
  }
  return {
    ops, log, calls: () => calls,
    started: (i: number) => nth(starts, i).promise,
    open: (i: number) => nth(gates, i).open(),
    free: () => {
      freed = true
      for (const g of gates) g.open()
    },
  }
}
/** A GitOps over `base` whose `started` settles once it starts a setup command (the clone is recorded by then). */
function watchedSetup(base: GitOps = git) {
  const called = gate()
  const ops: GitOps = {
    ...base,
    runSetup(command, cwd) {
      called.open()
      return base.runSetup(command, cwd)
    },
  }
  return { ops, started: called.promise }
}
/** The commit `refs/heads/<branch>` is at in `dir`, or undefined. */
const refIn = (dir: string, branch: string) =>
  run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: dir }).then((r) => r.stdout.trim(), () => undefined)
const branchListed = async (branch: string) => (await run('git', ['branch', '--list', branch], { cwd: repo })).stdout.includes(branch)
const exists = (p: string) => fs.access(p).then(() => true, () => false)
const planned = (key: string) => ({ key, title: `Task ${key}`, now: 'nothing', want: `${key} exists`, doneWhen: `${key}.txt is committed` })
const turnDone = (sessionId: string): ServerEvent =>
  ({ type: 'session.event', sessionId, envelope: { seq: 1, at: '2026-12-08T00:00:00Z', event: { type: 'turn.done', ok: true } } })
const stoppedTurnDone = (sessionId: string): ServerEvent =>
  ({ type: 'session.event', sessionId, envelope: { seq: 1, at: '2026-12-08T00:00:00Z', event: { type: 'turn.done', ok: false, stopped: true } } })

/** Creates a feature and runs it to plan review with tasks a and b (sessions s1, s2). */
async function toPlanReview(title = 'CSV export') {
  const f = await runner.create(project.id, title, 'Export rows as CSV')
  expect(await tool('s1', 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
  await runner.act(f.id, { type: 'plan_it' })
  await expectLive(f.id, 's2')
  expect(await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
  return f
}
/** Runs to task 1's implementer (s3) live. */
async function toImplementer() {
  const f = await toPlanReview()
  await runner.act(f.id, { type: 'start' })
  await expectLive(f.id, 's3')
  return { f, clone: view(f.id).clone! }
}
/** Commits `file` in the clone and has `sessionId` finish its task; returns that commit (the end commit once approved). */
async function finishTask(featureId: string, sessionId: string, file: string): Promise<string> {
  const cwd = view(featureId).clone!.sessionCwd
  await commitIn(cwd, file)
  const commit = (await run('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim()
  expect(await tool(sessionId, 'finish_task', { summary: `did ${file}` })).toEqual({ ok: true, text: FINISHED_REPLY })
  return commit
}

describe('WorkflowRunner.settled', { timeout: 30_000 }, () => {
  it('settled resolves at once on an idle runner', async () => {
    await expect(runner.settled()).resolves.toBeUndefined()
    expect(fake.created).toEqual([])
    expect(events).toEqual([])
  })

  it("settled resolves once every feature's queue and effects are empty", async () => {
    const f = await runner.create(project.id, 'CSV export', 'Export rows as CSV')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    const held = gate()
    fake.hold = held.promise
    await runner.act(f.id, { type: 'plan_it' }) // its planner start is held open
    const settling = runner.settled()
    fake.hold = undefined
    held.open()
    await settling
    expect(view(f.id).live).toMatchObject({ kind: 'planning', sessionId: 's2' })
  })

  it('settled waits for work scheduled by work it waited on', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    const gates = (pushBack: 'auto' | 'ask') => {
      settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack, dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    }
    gates('ask')
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    await runner.settled()
    await finishTask(f.id, 's4', 'b.txt')
    gates('auto')
    runner.gatesChanged() // the first push goes, for t1's end commit
    await held.started(0)
    gates('ask')
    await runner.act(f.id, { type: 'approve', taskId: 't2' }) // the target moves on with no push of its own
    const tip = view(f.id).push!.target!
    expect(tip).not.toBe(end1)
    gates('auto')
    // The first push's landing queues a second push for the new target: settled waits for that one too.
    const settling = runner.settled()
    held.free()
    await settling
    expect(view(f.id).push).toEqual({ target: tip, pushed: tip })
    expect(await refIn(repo, 'sennit/csv-export')).toBe(tip)
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`, `start ${tip}`, `end ${tip}`])
  })
})

describe('WorkflowRunner', { timeout: 30_000 }, () => {
  it('runs a feature from requirements to done', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const f = await runner.create(project.id, 'CSV export', 'Export rows as CSV')
    expect(f.phase).toBe('requirements')
    expect(fake.created[0]).toMatchObject({
      cwd: project.path, title: 'CSV export · requirements', workflow: { featureId: f.id, role: 'requirements', kind: 'requirements' },
      prompt: expect.stringContaining('Export rows as CSV'), model: 'default', permissionMode: 'default',
    })
    expect(view(f.id)).toMatchObject({ requirementsSessionId: 's1', live: { kind: 'requirements', sessionId: 's1' } })
    expect(await runner.startText(f.id)).toBe('Export rows as CSV')

    expect(await tool('s1', 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    expect(await runner.spec(f.id)).toEqual({ version: 1, markdown: '# Spec' })
    await runner.act(f.id, { type: 'plan_it' })
    await expectLive(f.id, 's2')
    expect(fake.created[1]).toMatchObject({ cwd: project.path, title: 'CSV export · planning', workflow: { role: 'planning', kind: 'planning' }, prompt: expect.stringContaining('# Spec') })
    expect(await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
    expect(featureAttention(view(f.id))).toEqual({ kind: 'plan_review' })

    await runner.act(f.id, { type: 'start' })
    const clone = await afterSettle(() => view(f.id).clone, 'clone')
    expect(clone.branch).toBe('sennit/csv-export')
    expect(clone.path).toBe(path.join(home, 'clones', project.id, 'csv-export'))
    expect(await currentBranch(clone.path)).toBe('sennit/csv-export')
    await expectLive(f.id, 's3')
    expect(fake.created[2]).toMatchObject({ cwd: clone.sessionCwd, title: 'CSV export · task 1 · implementer', workflow: { taskId: 't1', role: 'implementer', kind: 'implementer' } })
    expect(path.relative(clone.path, fake.created[2].cwd).startsWith('..')).toBe(false)
    // The first task starts from the new clone's HEAD.
    expect(view(f.id).tasks[0]).toMatchObject({ startCommit: clone.baseCommit, sessions: [{ sessionId: 's3', startHead: clone.baseCommit }] })
    await commitIn(clone.sessionCwd, 'a.txt')
    expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's4')
    expect(fake.created[3]).toMatchObject({ title: 'CSV export · task 1 · reviewer', workflow: { role: 'reviewer', kind: 'reviewer' }, prompt: expect.stringContaining('a.txt') })
    expect(await tool('s4', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    expect(view(f.id).tasks[0].status).toBe('your_review')
    expect(featureAttention(view(f.id))).toEqual({ kind: 'task_review', taskId: 't1' })
    expect((await runner.diff(f.id, 't1')).map((d) => d.path)).toEqual(['a.txt'])
    expect(await runner.diff(f.id, 't2')).toEqual([])
    await afterSettle(async () => (await runner.reviews(f.id, 't1')).length === 1, 'review written')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })

    await expectLive(f.id, 's5')
    expect(fake.created[4].prompt).toContain('Task a: did a') // earlier tasks
    await commitIn(clone.sessionCwd, 'b.txt')
    expect(await tool('s5', 'finish_task', { summary: 'did b' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    await runner.act(f.id, { type: 'approve', taskId: 't2' })
    expect(view(f.id).phase).toBe('done')
    expect((await runner.diff(f.id, 't2')).map((d) => d.path)).toEqual(['b.txt'])
    // The finished work is in the person's checkout on Sennit's branch; their own branch is untouched.
    const tip = (await run('git', ['rev-parse', 'HEAD'], { cwd: clone.path })).stdout.trim()
    await afterSettle(async () => (await refIn(repo, 'sennit/csv-export')) === tip, 'the final push')
    await afterSettle(() => view(f.id).push?.pushed === tip, 'the push recorded')
    expect(await currentBranch(project.path)).toBe('main')
    expect(await exists(path.join(repo, 'a.txt'))).toBe(false)
    expect(events.some((e) => e.type === 'feature.updated' && e.feature.phase === 'done')).toBe(true)

    // A fresh runner sees the same state on disk.
    const again = await load()
    expect(view(f.id, again)).toMatchObject({ phase: 'done', tasks: [{ status: 'approved' }, { status: 'approved' }] })
  })

  it('reads turn.done during the finish_task check as part of the same step (Review Focus 4)', async () => {
    // Once `hold` is set, the next clean check waits for it, saying when it started.
    let hold: { checking: ReturnType<typeof gate>; release: ReturnType<typeof gate> } | undefined
    const heldGit: GitOps = {
      ...git,
      async isClean(dir) {
        const h = hold
        hold = undefined
        if (h) {
          h.checking.open()
          await h.release.promise
        }
        return git.isClean(dir)
      },
    }
    await runner.shutdown()
    runner = await load(heldGit)
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    const h = { checking: gate(), release: gate() }
    hold = h
    const reply = tool('s3', 'finish_task', { summary: 'did a' })
    await h.checking.promise // the finish_task step is checking the clone
    runner.observe(turnDone('s3'))
    h.release.open()
    expect(await reply).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's4')
    expect(view(f.id).tasks[0].status).toBe('agent_review')
    const statuses = events.flatMap((e) => (e.type === 'feature.updated' ? e.feature.tasks.map((t) => t.status) : []))
    expect(statuses).not.toContain('needs_you')
  })

  it('an agent review with important issues starts a fixer with that review, two rounds, then your review', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's4')
    const issue = (problem: string) => ({ file: 'a.txt', problem, severity: 'important' })
    expect(await tool('s4', 'report_review', { result: 'issues', issues: [issue('round one bug')] })).toMatchObject({ ok: true })
    await expectLive(f.id, 's5')
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'fixing', round: 1 })
    expect(fake.created[4]).toMatchObject({ workflow: { kind: 'fixer' }, prompt: expect.stringContaining('round one bug') })
    await commitIn(clone.sessionCwd, 'fix1.txt')
    expect(await tool('s5', 'finish_task', { summary: 'fixed one' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'issues', issues: [issue('round two bug')] })).toMatchObject({ ok: true })
    await expectLive(f.id, 's7')
    // The second fixer answers the second review, never the first one again.
    expect(fake.created[6].prompt).toContain('round two bug')
    expect(fake.created[6].prompt).not.toContain('round one bug')
    await commitIn(clone.sessionCwd, 'fix2.txt')
    expect(await tool('s7', 'finish_task', { summary: 'fixed two' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await expectLive(f.id, 's8')
    expect(await tool('s8', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'your_review', round: 3 })
    expect(view(f.id).tasks[0].needsYou).toBeUndefined()
    await afterSettle(async () => (await runner.reviews(f.id, 't1')).length === 3, 'three reviews written')
  })

  it('a retried fixer answers the latest review', async () => {
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    await tool('s3', 'finish_task', { summary: 'did a' })
    await expectLive(f.id, 's4')
    await tool('s4', 'report_review', { result: 'issues', issues: [{ file: 'a.txt', problem: 'the bug', severity: 'important' }] })
    await expectLive(f.id, 's5')
    runner.observe({ type: 'session.updated', session: { ...fake.get('s5')!, state: 'error', error: 'Claude exited' } })
    await afterSettle(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    await runner.act(f.id, { type: 'retry', taskId: 't1' })
    await expectLive(f.id, 's6')
    expect(fake.created[5]).toMatchObject({ workflow: { kind: 'fixer' }, prompt: expect.stringContaining('the bug') })
  })

  it('treats turn.done without the tool call as stopped without finishing', async () => {
    const { f } = await toImplementer()
    runner.observe(turnDone('s3'))
    await afterSettle(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'stopped_without_finishing', retry: 'implementer' })
    await runner.act(f.id, { type: 'nudge' })
    await afterSettle(() => fake.sent.some(([id, t, mode]) => id === 's3' && t.includes('finish_task') && mode === 'next'), 'nudge sent')
  })

  it('a quick pause and resume does not read the interrupted turn as a stop', async () => {
    const { f } = await toImplementer()
    await runner.act(f.id, { type: 'pause' })
    await afterSettle(() => fake.interrupted.includes('s3'), 's3 interrupted')
    await runner.act(f.id, { type: 'resume' })
    await afterSettle(() => fake.sent.some(([id, t, mode]) => id === 's3' && t === RESUME_TEXT && mode === 'next'), 'resume sent')
    // The interrupted turn ends only now, after the resume.
    runner.observe(stoppedTurnDone('s3'))
    await expect(runner.act(f.id, { type: 'nudge' })).rejects.toThrow('Nothing to nudge.')
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'implementing' })
    // A later stop the person makes in the chat still counts.
    runner.observe(stoppedTurnDone('s3'))
    await afterSettle(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'stopped_without_finishing' })
  })

  it('a workflow interrupt asks to stop background tasks too', async () => {
    const { f } = await toImplementer()
    await runner.act(f.id, { type: 'pause' })
    await afterSettle(() => fake.interrupted.includes('s3'), 's3 interrupted')
    expect(fake.interruptOpts[fake.interrupted.indexOf('s3')]).toEqual({ stopTasks: true })
  })

  it('rejects bad tasks back to the planner with every error', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    await runner.act(f.id, { type: 'plan_it' })
    await expectLive(f.id, 's2')
    const empty = await tool('s2', 'save_tasks', { tasks: [] })
    expect(empty).toEqual({ ok: false, error: 'Sennit could not save these tasks:\n- Give at least one task.' })
    const bad = await tool('s2', 'save_tasks', { tasks: [{ ...planned('a'), want: '' }, { ...planned('a'), dependsOn: ['zz'] }] })
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.error).toContain('needs a want')
    expect(!bad.ok && bad.error).toContain('duplicate key')
    expect(view(f.id).phase).toBe('planning')
    expect(await tool('s2', 'save_tasks', { tasks: [planned('a')] })).toEqual({ ok: true, text: 'Saved 1 tasks. Stop here.' })
    expect(await tool('s2', 'nope', {})).toMatchObject({ ok: false, error: expect.stringContaining('no tool named nope') })
  })

  it('a session that fails to start needs you; retry starts a fresh one', async () => {
    const f = await toPlanReview()
    fake.failCreates = 1
    await runner.act(f.id, { type: 'start' })
    await afterSettle(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'session_failed', detail: 'Claude could not start', retry: 'implementer' })
    const creates = fake.created.length
    await runner.act(f.id, { type: 'retry', taskId: 't1' })
    await expectLive(f.id, 's3')
    expect(fake.created).toHaveLength(creates + 1)
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'implementing', sessions: [{ sessionId: 's3', kind: 'implementer' }] })
  })

  it('a start overtaken by a newer one never claims the live step', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    const g = gate()
    fake.hold = g.promise // keeps the first planner's session from existing yet
    await runner.act(f.id, { type: 'plan_it' })
    await runner.act(f.id, { type: 'replan' })
    g.open()
    fake.hold = undefined
    await expectLive(f.id, 's3')
    await afterSettle(() => fake.interrupted.includes('s2'), 'stale planner interrupted')
    expect(view(f.id).planningSessionIds).toEqual(['s3'])
    expect(await tool('s2', 'save_tasks', { tasks: [planned('a')] })).toMatchObject({ ok: false })
  })

  it('a session that errors needs you', async () => {
    const { f } = await toImplementer()
    runner.observe({ type: 'session.updated', session: { ...fake.get('s3')!, state: 'error', error: 'Claude exited' } })
    await afterSettle(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'session_failed', detail: 'Claude exited' })
  })

  it('an existing branch stops preparing with needs you (Review Focus 3)', async () => {
    const f = await toPlanReview()
    // Made after create picked the slug (create skips a slug whose branch exists).
    await run('git', ['branch', 'sennit/csv-export'], { cwd: repo })
    await runner.act(f.id, { type: 'start' })
    const blocked = await afterSettle(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
    expect(blocked.detail).toContain('sennit/csv-export')
    expect(view(f.id).clone).toBeUndefined()
    expect(view(f.id).phase).toBe('preparing')
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
    expect(featureAttention(view(f.id))).toEqual({ kind: 'needs_you', reason: 'setup_failed' })
  })

  it('a feature in a project with no git identity stops at prepare with git_identity_missing and creates no clone', async () => {
    await run('git', ['config', '--unset', 'user.name'], { cwd: repo })
    await run('git', ['config', '--unset', 'user.email'], { cwd: repo })
    let creates = 0
    await runner.shutdown()
    runner = await load({ ...git, createClone: (o) => { creates += 1; return git.createClone(o) } })
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await afterSettle(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'git_identity_missing', retry: 'prepare' })
    expect(blocked.detail).toContain('git config --global user.name')
    expect(creates).toBe(0)
    expect(view(f.id).clone).toBeUndefined()
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
  })

  it('identity set only in the checkout passes the check', async () => {
    const { f, clone } = await toImplementer() // the repo's identity is local-only: the global config is empty
    expect(clone.branch).toBe('sennit/csv-export')
    expect(view(f.id).blocked).toBeUndefined()
  })

  it('comes back paused after a restart and resumes the same session (Review Focus 2)', async () => {
    const { f } = await toImplementer()
    await runner.shutdown()
    const again = await load()
    expect(view(f.id, again).paused).toEqual({ resume: { kind: 'message', sessionId: 's3' } })
    await again.act(f.id, { type: 'resume' })
    await afterSettle(() => fake.sent.some(([id, t, mode]) => id === 's3' && t === RESUME_TEXT && mode === 'next'), 'resume sent')
    expect(view(f.id, again).paused).toBeUndefined()
  })

  it('a restart during setup needs you, and retry reuses the recorded clone (Review Focus 2)', async () => {
    let creates = 0
    const counting: GitOps = { ...git, createClone: (o) => { creates += 1; return git.createClone(o) } }
    const setup = watchedSetup(counting)
    await runner.shutdown()
    runner = await load(setup.ops)
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await setup.started
    const clone = view(f.id).clone!
    expect(view(f.id).setup?.status).toBe('running')
    await runner.shutdown()

    const again = await load(counting)
    expect(view(f.id, again)).toMatchObject({ phase: 'preparing', setup: { status: 'failed' }, blocked: { reason: 'setup_failed', retry: 'prepare' } })
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "0"' }
    await again.act(f.id, { type: 'retry' })
    await expectLive(f.id, 's3', again)
    expect(view(f.id, again)).toMatchObject({ phase: 'running', clone, setup: { status: 'ok' } })
    expect(creates).toBe(1)
  })

  it('a failed include copy undoes the new clone; retry starts clean', async () => {
    let failCopy = true
    const failing: GitOps = {
      ...git,
      async copyIncludes(gitRoot, cloneRoot) {
        if (failCopy) throw new Error('disk full')
        return git.copyIncludes(gitRoot, cloneRoot)
      },
    }
    await runner.shutdown()
    runner = await load(failing)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await afterSettle(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
    expect(blocked.detail).toContain('disk full')
    expect(blocked.detail).not.toContain('could not remove')
    expect(view(f.id).clone).toBeUndefined()
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv-export'], { cwd: repo })).stdout.trim()).toBe('')

    failCopy = false
    await runner.act(f.id, { type: 'retry' })
    await expectLive(f.id, 's3')
    expect(view(f.id)).toMatchObject({ phase: 'running', clone: { branch: 'sennit/csv-export' } })
  })

  it('names a failed cleanup after a failed include copy', async () => {
    const failing: GitOps = {
      ...git,
      async copyIncludes() { throw new Error('disk full') },
      async removeClone() { throw new Error('folder locked') },
    }
    await runner.shutdown()
    runner = await load(failing)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await afterSettle(() => view(f.id).blocked, 'blocked')
    expect(blocked.detail).toBe('Sennit could not copy the .worktreeinclude files: disk full (Sennit could not remove the new clone: folder locked)')
    await git.removeClone(path.join(home, 'clones', project.id, 'csv-export'))
  })

  it('runs the setup command and copies included files', async () => {
    await fs.writeFile(path.join(repo, 'x.env'), 'SECRET=1\n')
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'x.env\n')
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\',\'1\')"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await expectLive(f.id, 's3')
    const clone = view(f.id).clone!
    expect(view(f.id).setup).toMatchObject({ status: 'ok', command: settings.workflow.projects[project.id].setupCommand })
    expect(await fs.readFile(path.join(clone.sessionCwd, 'setup.txt'), 'utf8')).toBe('1')
    expect(await fs.readFile(path.join(clone.path, 'x.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it('a failed setup needs you; continue anyway starts the first task', async () => {
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "console.log(\'boom\'); process.exit(3)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await afterSettle(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'setup' })
    expect(blocked.detail).toContain('boom')
    await runner.act(f.id, { type: 'continue_anyway' })
    await expectLive(f.id, 's3')
  })

  it('set_tasks edits waiting tasks and marks them edited', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    await runner.act(f.id, { type: 'plan_it' })
    await expect(runner.act(f.id, { type: 'set_tasks', tasks: [] })).rejects.toThrow('Wait for the planner to finish.')
    await expectLive(f.id, 's2')
    await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })

    const edit = (id: string | undefined, title: string) => ({ ...(id ? { id } : {}), title, now: 'n', want: 'w', doneWhen: 'd' })
    const v = await runner.act(f.id, { type: 'set_tasks', tasks: [edit('t2', 'B first'), edit(undefined, 'New one'), edit('t1', 'A last')] })
    expect(v.tasksEdited).toBe(true)
    expect(v.tasks.map((t) => [t.id, t.order, t.title])).toEqual([['t2', 1, 'B first'], ['t3', 2, 'New one'], ['t1', 3, 'A last']])
    await expect(runner.act(f.id, { type: 'set_tasks', tasks: [{ ...edit('t1', 'A'), want: '' }] })).rejects.toThrow('needs a want')
    expect(view(f.id).tasks).toHaveLength(3)
    const again = await load()
    expect(view(f.id, again)).toMatchObject({ tasksEdited: true, tasks: [{ id: 't2' }, { id: 't3' }, { id: 't1' }] })
    await expect(runner.act(f.id, { type: 'replan' })).rejects.toThrow("You've edited the tasks. Confirm to replace them.")
  })

  it('refuses actions the machine refuses, and unknown features', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await expect(runner.act(f.id, { type: 'plan_it' })).rejects.toThrow('Save a spec first.')
    await expect(runner.act('nope', { type: 'plan_it' })).rejects.toThrow()
    expect(view(f.id).phase).toBe('requirements')
  })

  it('create checks the project and title, and makes slugs unique', async () => {
    await expect(runner.create('nope', 'X')).rejects.toThrow('Features need a git project.')
    const plain = { ...project, gitRoot: undefined }
    const r2 = await WorkflowRunner.load({ ...depsWith(), projects: { get: () => plain, list: () => [plain] } })
    runners.push(r2)
    await expect(r2.create(project.id, 'X')).rejects.toThrow('Features need a git project.')
    await expect(runner.create(project.id, '   ')).rejects.toThrow()
    const a = await runner.create(project.id, 'CSV export')
    const b = await runner.create(project.id, 'CSV  export!')
    const c = await runner.create(project.id, 'csv export')
    expect([a.slug, b.slug, c.slug]).toEqual(['csv-export', 'csv-export-2', 'csv-export-3'])
    expect(runner.list().map((x) => x.id).sort()).toEqual([a.id, b.id, c.id].sort())
  })

  it('a new feature with a deleted one\'s title gets a fresh slug, since the old branch is kept', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    await finishTask(f.id, 's3', 'a.txt')
    await expectLive(f.id, 's4')
    await afterSettle(() => branchListed('sennit/csv-export'), 'the push')
    await runner.remove(f.id, { removeClone: true })
    expect(await branchListed('sennit/csv-export')).toBe(true)
    const again = await runner.create(project.id, 'CSV export')
    expect(again.slug).toBe('csv-export-2')
    await tool('s5', 'save_spec', { markdown: '# Spec' })
    await runner.act(again.id, { type: 'plan_it' })
    await expectLive(again.id, 's6')
    await tool('s6', 'save_tasks', { tasks: [planned('a')] })
    await runner.act(again.id, { type: 'start' })
    const live = await afterSettle(() => view(again.id).live?.sessionId, 'implementer live')
    expect(view(again.id)).toMatchObject({ phase: 'running', clone: { branch: 'sennit/csv-export-2' } })
    expect(view(again.id).blocked).toBeUndefined()
    expect(fake.get(live)?.workflow?.kind).toBe('implementer')
  })

  it('a slug whose clone folder is still there is skipped', async () => {
    await fs.mkdir(path.join(home, 'clones', project.id, 'csv-export'), { recursive: true })
    expect((await runner.create(project.id, 'CSV export')).slug).toBe('csv-export-2')
  })

  it('create removes the requirements session when the feature cannot be saved', async () => {
    const createSession = fake.create.bind(fake)
    fake.create = async (req) => {
      const s = await createSession(req)
      // Make the next save fail.
      db.exec("CREATE TEMP TRIGGER boom BEFORE UPDATE ON features BEGIN SELECT RAISE(ABORT, 'boom'); END")
      return s
    }
    await expect(runner.create(project.id, 'CSV export')).rejects.toThrow()
    expect(fake.removed).toEqual(['s1'])
    expect(fake.get('s1')).toBeUndefined()
    expect(runner.list()).toEqual([])
  })

  it('create removes the feature when its session cannot start', async () => {
    fake.failCreates = 1
    await expect(runner.create(project.id, 'CSV export')).rejects.toThrow('Claude could not start')
    expect(runner.list()).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS n FROM features').get()).toEqual({ n: 0 })
  })

  it('launchFor serves the role tools and brief only for known features', async () => {
    const f = await runner.create(project.id, 'CSV export')
    const launch = runner.launchFor(metaOf('s1'))!
    expect(launch.allowedTools).toEqual(['mcp__sennit__save_spec', 'mcp__sennit__list_features', 'mcp__sennit__read_feature'])
    expect(launch.briefFile).toMatch(/requirements\.md$/)
    expect(launch.tools.tools().map((t) => t.name)).toEqual(['save_spec', 'list_features', 'read_feature'])
    expect(runner.launchFor({ ...metaOf('s1'), workflow: { featureId: 'gone', role: 'requirements', kind: 'requirements' } })).toBeUndefined()
    const { workflow: _w, ...plain } = metaOf('s1')
    expect(runner.launchFor(plain)).toBeUndefined()
    expect(await tool('s1', 'save_spec', { markdown: '' })).toMatchObject({ ok: false })
    expect(view(f.id).specVersion).toBe(0)
  })

  it('shutdown during prepare records the clone, so the restart reuses it', async () => {
    const held = heldClone()
    await runner.shutdown()
    runner = await load(held.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await held.started
    const down = runner.shutdown()
    held.open()
    await down

    const again = await load(held.ops)
    const clone = view(f.id, again).clone
    expect(clone?.branch).toBe('sennit/csv-export')
    expect(view(f.id, again)).toMatchObject({ phase: 'running', paused: { resume: { kind: 'start', session: 'implementer', taskId: 't1' } } })
    expect(fake.created).toHaveLength(2) // no implementer started while closing
    await again.act(f.id, { type: 'resume' })
    await expectLive(f.id, 's3', again)
    expect(fake.created[2].cwd).toBe(clone!.sessionCwd)
    expect(held.creates()).toBe(1)
  })

  it('remove during prepare waits for it and removes the clone it made', async () => {
    const held = heldClone()
    await runner.shutdown()
    runner = await load(held.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await held.started
    const removing = runner.remove(f.id, { removeClone: true })
    held.open()
    await removing
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
    expect(await branchListed('sennit/csv-export')).toBe(false) // never pushed, so the checkout never had it
    expect(fake.created.length).toBe(fake.removed.length) // every session it started is gone
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
  })

  it('remove during a session start removes the session it made', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    const g = gate()
    fake.hold = g.promise
    await runner.act(f.id, { type: 'plan_it' })
    await fake.holding(1) // the planner's create is called
    const removing = runner.remove(f.id, { removeClone: false })
    fake.hold = undefined
    g.open()
    await removing
    expect(fake.removed.sort()).toEqual(['s1', 's2'])
    expect(fake.get('s2')).toBeUndefined()
  })

  it('remove stops the sessions before removing the clone they run in', async () => {
    const { f, clone } = await toImplementer()
    // Stands in for Claude: a process whose cwd is in the clone, which Windows won't let Sennit delete.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: clone.sessionCwd, stdio: 'ignore' })
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    cleanups.push(async () => { child.kill(); await exited })
    const removeSession = fake.remove.bind(fake)
    fake.remove = async (id) => {
      if (id === 's3') {
        child.kill()
        await exited
      }
      return removeSession(id)
    }
    await runner.remove(f.id, { removeClone: true })
    expect(await exists(clone.path)).toBe(false)
    expect(runner.get(f.id)).toBeUndefined()
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
  })

  it('remove during setup stops the setup before removing the clone', async () => {
    const setup = watchedSetup()
    await runner.shutdown()
    runner = await load(setup.ops)
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await setup.started
    const clone = view(f.id).clone!
    expect(view(f.id).setup?.status).toBe('running')
    await runner.remove(f.id, { removeClone: true })
    expect(await exists(clone.path)).toBe(false)
    expect(runner.get(f.id)).toBeUndefined()
  })

  it('shutdown waits for a running setup command to be killed', async () => {
    settings.workflow.projects[project.id] = {
      setupCommand: 'node -e "require(\'fs\').writeFileSync(\'setup.pid\', String(process.pid)); setTimeout(() => {}, 60000)"',
    }
    const setup = watchedSetup()
    await runner.shutdown()
    runner = await load(setup.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await setup.started
    const clone = view(f.id).clone!
    // The setup command is its own process: only its pid file says it is running.
    const pid = Number(await waitFor(async () => {
      const text = await fs.readFile(path.join(clone.sessionCwd, 'setup.pid'), 'utf8').catch(() => '')
      return text === '' ? undefined : text
    }, 'the setup to start'))
    await runner.shutdown()
    expect(() => process.kill(pid, 0)).toThrow() // gone as soon as shutdown returns
  })

  it('waits for a pending review write before deleting the feature folder', async () => {
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    await tool('s3', 'finish_task', { summary: 'did a' })
    await expectLive(f.id, 's4')
    const g = gate()
    const order: string[] = []
    const realWrite = FeatureStore.prototype.writeReview
    const writeSpy = vi.spyOn(FeatureStore.prototype, 'writeReview').mockImplementation(async function (this: FeatureStore, ...args) {
      await g.promise
      const written = await realWrite.apply(this, args)
      order.push('review written')
      return written
    })
    const realRemove = FeatureStore.prototype.remove
    const removeSpy = vi.spyOn(FeatureStore.prototype, 'remove').mockImplementation(async function (this: FeatureStore, ...args) {
      order.push('store removed')
      return realRemove.apply(this, args)
    })
    // The write is let go only once remove is stopping the sessions, the step before it would wait for the write.
    const removeSession = fake.remove.bind(fake)
    fake.remove = async (id) => {
      g.open()
      return removeSession(id)
    }
    try {
      await tool('s4', 'report_review', { result: 'clean', issues: [] }) // the review write starts, and waits
      await runner.remove(f.id, { removeClone: false })
    } finally {
      g.open()
      writeSpy.mockRestore()
      removeSpy.mockRestore()
    }
    expect(order).toEqual(['review written', 'store removed'])
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
  })

  it('deletes the feature and reports a clone it could not remove', async () => {
    const osText = 'EBUSY: resource busy or locked'
    const failing: GitOps = { ...git, async removeClone() { throw new Error(osText) } }
    await runner.shutdown()
    runner = await load(failing)
    const { f, clone } = await toImplementer()
    const result = await runner.remove(f.id, { removeClone: true })
    // Nothing was ever pushed, so no branch in the project folder is promised.
    expect(result.cloneError).toBe(
      `Sennit deleted the feature but couldn't remove its clone at ${clone.path}. Delete that folder yourself; nothing from it was pushed to your project folder. (${osText})`,
    )
    expect(runner.get(f.id)).toBeUndefined()
    expect(runner.list().some((x) => x.id === f.id)).toBe(false)
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
    expect(fake.removed.sort()).toEqual(['s1', 's2', 's3'])
    expect(events).toContainEqual({ type: 'feature.removed', featureId: f.id })
    await git.removeClone(clone.path)
  })

  it('a clone it could not remove after a push names the branch kept in the project folder', async () => {
    const osText = 'EBUSY: resource busy or locked'
    const failing: GitOps = { ...git, async removeClone() { throw new Error(osText) } }
    await runner.shutdown()
    runner = await load(failing)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await afterSettle(() => view(f.id).push?.pushed === end, 'the push recorded')
    const result = await runner.remove(f.id, { removeClone: true })
    expect(result.cloneError).toBe(
      `Sennit deleted the feature but couldn't remove its clone at ${clone.path}. Delete that folder yourself; the branch ${clone.branch} in your project folder is kept. (${osText})`,
    )
    await git.removeClone(clone.path)
  })

  it('a stored feature whose push target was never pushed is pushed when Sennit loads it', async () => {
    const clonePath = path.join(home, 'clones', project.id, 'old')
    const clone = await git.createClone({ projectPath: repo, gitRoot: repo, clonePath, branch: 'sennit/old' })
    await commitIn(clone.sessionCwd, 'a.txt')
    const target = (await run('git', ['rev-parse', 'HEAD'], { cwd: clonePath })).stdout.trim()
    const now = '2026-12-08T00:00:00Z'
    const feature = {
      id: 'stored', projectId: project.id, title: 'Old', slug: 'old', createdAt: now, updatedAt: now,
      phase: 'done' as const, specVersion: 1, tasksEdited: false, planningSessionIds: [], clone, push: { target },
    }
    const store = new FeatureStore(db)
    await store.create(feature, '')
    await store.save(feature, [])
    const again = await load()
    await afterSettle(async () => (await refIn(repo, 'sennit/old')) === target, 'the push on load')
    await afterSettle(() => view('stored', again).push?.pushed === target, 'the push recorded')
  })

  it('remove deletes the store folder and the clone, keeps the branch in the project folder', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await afterSettle(async () => (await refIn(repo, 'sennit/csv-export')) === end, 'the push')
    const meta = metaOf('s1')
    expect(await runner.remove(f.id, { removeClone: true })).toEqual({})
    expect(await exists(clone.path)).toBe(false)
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
    expect(events).toContainEqual({ type: 'feature.removed', featureId: f.id })
    expect(fake.removed.sort()).toEqual(['s1', 's2', 's3', 's4'])
    expect(runner.get(f.id)).toBeUndefined()
    expect(runner.launchFor(meta)).toBeUndefined()
  })

  it('remove with removeClone false keeps the clone folder', async () => {
    const { f, clone } = await toImplementer()
    expect(await runner.remove(f.id, { removeClone: false })).toEqual({})
    expect(await exists(clone.path)).toBe(true)
    expect((await runner.create(project.id, 'CSV export')).slug).toBe('csv-export-2')
  })

  // ---- pushing back to the checkout ----

  it('with task review off, a finished task is pushed to the project folder at its end commit', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f, clone } = await toImplementer()
    expect(await runner.unpushed(f.id)).toBe(0)
    const end = await finishTask(f.id, 's3', 'a.txt')
    await expectLive(f.id, 's4')
    await afterSettle(async () => (await refIn(repo, 'sennit/csv-export')) === end, 'the push')
    await afterSettle(() => view(f.id).push?.pushed === end, 'the push recorded')
    expect(view(f.id).push).toEqual({ target: end, pushed: end })
    expect(await runner.unpushed(f.id)).toBe(0)
    await commitIn(clone.sessionCwd, 'b.txt')
    expect(await runner.unpushed(f.id)).toBe(1)
    expect(await currentBranch(repo)).toBe('main')
  })

  it('pushes the approved task, not the next task\'s commits made before the push ran (Review Focus 2)', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    expect(view(f.id).tasks[0].endCommit).toBe(end)
    await held.started(0)
    await commitIn(clone.sessionCwd, 'b.txt') // the next implementer's work, not yet reviewed
    held.open(0)
    await expectLive(f.id, 's4')
    expect(view(f.id).push?.pushed).toBe(end)
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
    expect(await runner.unpushed(f.id)).toBe(1)
  })

  it('a push refused because the branch is checked out keeps the run going; Retry push lands it (Review Focus 1)', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    // The person checks out Sennit's branch in their project folder (made after the clone, so Start didn't refuse).
    await run('git', ['checkout', '-q', '-b', 'sennit/csv-export'], { cwd: repo })
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    const error = await afterSettle(() => view(f.id).push?.error, 'the push error')
    expect(error).toContain('checked out')
    expect(view(f.id)).toMatchObject({ phase: 'running', push: { target: end } })
    expect(view(f.id).push?.pushed).toBeUndefined()
    await expectLive(f.id, 's4')
    expect(view(f.id).tasks[1].status).toBe('implementing')
    expect(featureAttention(view(f.id))).toEqual({ kind: 'push' })

    await run('git', ['checkout', '-q', 'main'], { cwd: repo })
    await runner.act(f.id, { type: 'push' })
    await afterSettle(() => view(f.id).push?.pushed === end, 'the retried push recorded')
    expect(view(f.id).push).toEqual({ target: end, pushed: end })
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
    expect(featureAttention(view(f.id))).toBeUndefined()
  })

  it('a push waiting under ask goes out when the gate is switched to auto', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'ask', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    await expectLive(f.id, 's4')
    expect(view(f.id).push).toEqual({ target: end })
    settings.workflow.gates = { ...settings.workflow.gates, pushBack: 'auto', dependencyStart: 'auto' }
    runner.gatesChanged()
    await afterSettle(() => view(f.id).push?.pushed === end, 'the push recorded')
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
  })

  it('a missing project fails the push in plain words', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    await finishTask(f.id, 's3', 'a.txt')
    const real = project
    project = { ...project, id: 'gone' }
    try {
      await runner.act(f.id, { type: 'approve', taskId: 't1' })
      expect(await afterSettle(() => view(f.id).push?.error, 'the push error')).toBe("Sennit can't find this feature's project.")
      // The approval also started the next implementer, which needs the project too: that task needs you.
      await afterSettle(() => view(f.id).tasks.find((t) => t.id === 't2')?.status === 'needs_you', 'the next task needs you')
    } finally {
      project = real
    }
  })

  it('runs one push at a time per feature, in order, each pushing the target when it runs', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    const gates = (pushBack: 'auto' | 'ask') => {
      settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack, dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    }
    // Task 1 is approved with the push on ask, so its implementer can start with nothing held yet.
    gates('ask')
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await expectLive(f.id, 's4')
    gates('auto')
    runner.gatesChanged() // the first push goes, and is held
    await held.started(0)
    await finishTask(f.id, 's4', 'b.txt') // the last task: done, and the target moves to HEAD
    expect(view(f.id).phase).toBe('done')
    const tip = view(f.id).push!.target!
    expect(held.calls()).toBe(1) // the second push waits for the first
    held.open(0)
    await held.started(1)
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`, `start ${tip}`])
    held.open(1)
    await settle()
    expect(view(f.id).push?.pushed).toBe(tip)
    expect(await refIn(repo, 'sennit/csv-export')).toBe(tip)
    expect(held.calls()).toBe(2)
  })

  it('a settings save that leaves pushBack as it was starts no extra push', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await held.started(0)
    runner.gatesChanged() // as the route does on every settings save, e.g. when a model default changed
    // A call that changes nothing, queued behind the gates_changed event: once it returns, the event was applied
    // while the push still ran.
    await tool('s1', 'list_features', {}) // the requirements session's tools take it
    held.free() // an extra push would now run, not wait
    await settle()
    expect(view(f.id).push?.pushed).toBe(end1)
    expect(held.calls()).toBe(1)
  })

  it('remove waits for a running push before deleting the clone, and starts no queued one', async () => {
    const held = heldPush()
    const ops: GitOps = {
      ...held.ops,
      async removeClone(p) {
        held.log.push('remove clone')
        return git.removeClone(p)
      },
    }
    await runner.shutdown()
    runner = await load(ops)
    const gates = (pushBack: 'auto' | 'ask') => {
      settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack, dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    }
    // Task 1 is approved with the push on ask, so its implementer can start with nothing held yet.
    gates('ask')
    const { f, clone } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await expectLive(f.id, 's4')
    gates('auto')
    runner.gatesChanged() // the first push goes, and is held
    await held.started(0)
    await finishTask(f.id, 's4', 'b.txt') // queues a second push behind the first
    const removing = runner.remove(f.id, { removeClone: true })
    held.open(0)
    expect(await removing).toEqual({})
    // The clone went only after the running push ended; the queued one never started.
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`, 'remove clone'])
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end1)
    expect(await exists(clone.path)).toBe(false)
  })

  it('shutdown lets a running push finish and records it', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await held.started(0)
    const closing = runner.shutdown()
    held.open(0)
    await closing
    held.log.push('down')
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`, 'down'])
    const again = await load()
    expect(view(f.id, again).push).toEqual({ target: end1, pushed: end1 })
  })

  it('a feature stored mid-run with a worktree and no clone loads blocked, and remove leaves its folder alone', async () => {
    const worktreePath = path.join(home, 'worktrees', project.id, 'old')
    await fs.mkdir(worktreePath, { recursive: true })
    const now = '2026-12-08T00:00:00Z'
    const feature = {
      id: 'legacy', projectId: project.id, title: 'Old', slug: 'old', createdAt: now, updatedAt: now,
      phase: 'running' as const, specVersion: 1, tasksEdited: false, planningSessionIds: [],
      worktree: { branch: 'sennit/old', path: worktreePath, sessionCwd: worktreePath, baseCommit: 'abc' },
    }
    const store = new FeatureStore(db)
    await store.create(feature, '')
    await store.save(feature, [])
    const again = await load()
    const v = view('legacy', again)
    expect(featureAttention(v)).toEqual({ kind: 'needs_you', reason: 'started_in_worktree' })
    expect(v.clone).toBeUndefined()
    expect(fake.created).toHaveLength(0)
    expect(await again.unpushed('legacy')).toBe(0)
    expect(await again.remove('legacy', { removeClone: true })).toEqual({})
    expect(await exists(worktreePath)).toBe(true)
  })
})

/** Creates a feature in `projectId` and runs it to plan review with `tasks`. */
async function plannedFeature(projectId: string, title: string, tasks: unknown[]): Promise<FeatureView> {
  const f = await runner.create(projectId, title, 'x')
  expect(await tool(f.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
  await runner.act(f.id, { type: 'plan_it' })
  const planner = await afterSettle(() => view(f.id).live?.sessionId, `the planner of ${title}`)
  expect(await tool(planner, 'save_tasks', { tasks })).toMatchObject({ ok: true })
  return view(f.id)
}
/** The live session of `kind` in the feature, once it has started. */
const liveOf = (featureId: string, kind = 'implementer', r: WorkflowRunner = runner) =>
  afterSettle(() => {
    const live = view(featureId, r).live
    return live?.kind === kind && live.sessionId
  }, `the ${kind} of ${featureId}`)
const createdFor = (featureId: string, kind: string) =>
  fake.created.filter((c) => c.workflow?.featureId === featureId && c.workflow.kind === kind)
/** Up (p1, tasks a and b) runs to its first implementer; Down (in `downProject`) depends on Up's task 1 and is started, blocked. */
async function upAndDown(downProject: string, downTasks: unknown[] = []) {
  const up = await plannedFeature('p1', 'Up', [planned('a'), planned('b')])
  await runner.act(up.id, { type: 'start' })
  const upImpl = await liveOf(up.id)
  const down = await plannedFeature(downProject, 'Down', [...downTasks, { ...planned('c'), dependsOn: [`${up.id}/t1`] }])
  await runner.act(down.id, { type: 'start' })
  if (downTasks.length === 0) await afterSettle(() => view(down.id).tasks[0].status === 'blocked', 'Down blocked')
  return { up: view(up.id), down: view(down.id), upImpl }
}
/** Commits `file` with `text` in the feature's clone and has `sessionId` finish its task. */
async function finishWith(featureId: string, sessionId: string, file: string, text: string): Promise<void> {
  const cwd = view(featureId).clone!.sessionCwd
  await fs.writeFile(path.join(cwd, file), text)
  await run('git', ['add', file], { cwd })
  await run('git', [...commitArgs, '-m', `add ${file}`], { cwd })
  expect(await tool(sessionId, 'finish_task', { summary: `did ${file}` })).toEqual({ ok: true, text: FINISHED_REPLY })
}
/** A merge in a clone needs an identity: clones copy the checkout's. */
async function setIdentity(dir: string) {
  await run('git', ['config', 'user.name', 't'], { cwd: dir })
  await run('git', ['config', 'user.email', 't@example.invalid'], { cwd: dir })
}
const headOf = async (dir: string) => (await run('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim()

describe('WorkflowRunner: dependencies across features', { timeout: 60_000 }, () => {
  const offReview = () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
  }

  it('a feature in another project waits on an upstream task, then runs on a snapshot of it', async () => {
    offReview()
    const { up, down, upImpl } = await upAndDown('p2')
    expect(down.tasks[0].status).toBe('blocked')
    expect(createdFor(down.id, 'implementer')).toHaveLength(0)
    const end = await finishTask(up.id, upImpl, 'a.txt')
    await liveOf(down.id)
    expect(createdFor(down.id, 'implementer')).toHaveLength(1)
    const v = view(down.id)
    expect(v.tasks[0].status).toBe('implementing')
    const link = v.tasks[0].links![0]
    expect(link).toMatchObject({ ref: `${up.id}/t1`, mode: 'snapshot', commit: end, upstreamTitle: 'Up', upstreamBranch: 'sennit/up' })
    expect(link.path).toBe(snapshotDir(home, up.id, end))
    expect(path.relative(path.join(home, 'snapshots', up.id), link.path!).startsWith('..')).toBe(false)
    // A snapshot is a plain clone: its line endings follow the git settings it finds, not the checkout's.
    expect(await fs.readFile(path.join(link.path!, 'a.txt'), 'utf8')).toMatch(/^a\.txt\r?\n$/)
    expect(v.landing).toEqual([{ kind: 'snapshot', featureId: up.id, title: 'Up', branch: 'sennit/up' }])
  })

  it('a dependency in the same repo stacks the upstream work into the clone', async () => {
    offReview()
    await setIdentity(repo)
    const { up, down, upImpl } = await upAndDown('p1')
    const end = await finishTask(up.id, upImpl, 'a.txt')
    await liveOf(down.id)
    const clone = view(down.id).clone!
    expect(await fs.readFile(path.join(clone.sessionCwd, 'a.txt'), 'utf8')).toBe('a.txt\n')
    const head = await headOf(clone.sessionCwd)
    const parents = (await run('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd: clone.sessionCwd })).stdout.trim().split(' ')
    expect(parents).toHaveLength(3)
    expect(parents[2]).toBe(end)
    const t = view(down.id).tasks[0]
    expect(t.startCommit).toBe(head)
    expect(t.links).toEqual([{ ref: `${up.id}/t1`, mode: 'stack', commit: end, upstreamTitle: 'Up', upstreamBranch: 'sennit/up' }])
    expect(view(down.id).landing).toEqual([{ kind: 'stack', branch: 'sennit/up' }])
  })

  it('two projects whose repos share an origin stack too', async () => {
    offReview()
    await setIdentity(repo)
    const repo3 = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-runner-repo3-')))
    cleanups.push(() => fs.rm(repo3, { recursive: true, force: true }))
    await run('git', ['clone', '-q', repo, repo3])
    await setIdentity(repo3)
    await run('git', ['remote', 'add', 'origin', 'https://example.com/team/app.git'], { cwd: repo })
    await run('git', ['remote', 'set-url', 'origin', 'git@example.com:team/app.git'], { cwd: repo3 })
    moreProjects.push({ id: 'p3', name: 'repo3', path: repo3, gitRoot: repo3, branch: 'main' })
    const { up, down, upImpl } = await upAndDown('p3')
    await finishTask(up.id, upImpl, 'a.txt')
    await liveOf(down.id)
    expect(view(down.id).tasks[0].links![0].mode).toBe('stack')
    expect(await exists(path.join(view(down.id).clone!.sessionCwd, 'a.txt'))).toBe(true)
  })

  it('a merge conflict needs you with the files named', async () => {
    offReview()
    await setIdentity(repo)
    const { up, down, upImpl } = await upAndDown('p1', [planned('first')])
    const downImpl = await liveOf(down.id)
    await finishWith(down.id, downImpl, 'x.txt', 'down\n')
    await afterSettle(() => view(down.id).tasks[1].status === 'blocked', 'Down task 2 blocked')
    await finishWith(up.id, upImpl, 'x.txt', 'up\n')
    const t = await afterSettle(() => view(down.id).tasks.find((x) => x.status === 'needs_you'), 'the conflict')
    expect(t.needsYou).toEqual({
      reason: 'stack_conflict', retry: 'link',
      detail: `Merging sennit/up conflicts in: x.txt. Merge sennit/up from ${view(up.id).clone!.path} into ${view(down.id).clone!.path} yourself, resolve the conflicts and Retry, or remove the dependency.`,
    })
    expect(view(down.id).linking).toBeUndefined()
  })

  it('a conflict after an earlier upstream was stacked says that merge stays', async () => {
    offReview()
    await setIdentity(repo)
    const up = await plannedFeature('p1', 'Up', [planned('a'), planned('b')])
    await runner.act(up.id, { type: 'start' })
    const upImpl = await liveOf(up.id)
    const up2 = await plannedFeature('p1', 'Up two', [planned('e'), planned('f')])
    await runner.act(up2.id, { type: 'start' })
    const up2Impl = await liveOf(up2.id)
    const down = await plannedFeature('p1', 'Down', [planned('first'), { ...planned('c'), dependsOn: [`${up.id}/t1`, `${up2.id}/t1`] }])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    await finishWith(down.id, downImpl, 'x.txt', 'down\n')
    await afterSettle(() => view(down.id).tasks[1].status === 'blocked', 'Down task 2 blocked')
    await finishWith(up.id, upImpl, 'a.txt', 'a\n')
    await afterSettle(() => view(up.id).tasks[0].status === 'approved', 'Up task 1 approved')
    await finishWith(up2.id, up2Impl, 'x.txt', 'up\n')
    const t = await afterSettle(() => view(down.id).tasks.find((x) => x.status === 'needs_you'), 'the conflict')
    expect(t.needsYou?.reason).toBe('stack_conflict')
    expect(t.needsYou?.detail).toBe(
      `Merging sennit/up-two conflicts in: x.txt. Merge sennit/up-two from ${view(up2.id).clone!.path} into ${view(down.id).clone!.path} yourself, `
      + 'resolve the conflicts and Retry, or remove the dependency. sennit/up is already merged into this branch and stays if you remove this dependency.',
    )
  })

  it('deleting the upstream feature sends a blocked dependent to needs you, naming it (Review Focus 1)', async () => {
    const { up, down } = await upAndDown('p2')
    await runner.remove(up.id, { removeClone: true })
    const t = await afterSettle(() => view(down.id).tasks.find((x) => x.status === 'needs_you'), 'dependency lost')
    expect(t.needsYou).toMatchObject({ reason: 'dependency_lost', detail: 'Up was deleted', retry: 'link' })
  })

  it('removing the features that use a snapshot deletes its folder', async () => {
    offReview()
    const { up, down, upImpl } = await upAndDown('p2')
    await finishTask(up.id, upImpl, 'a.txt')
    await liveOf(down.id)
    const snap = view(down.id).tasks[0].links![0].path!
    expect(await exists(snap)).toBe(true)
    await runner.remove(up.id, { removeClone: true })
    expect(await exists(snap)).toBe(true) // Down's task still links it
    await runner.remove(down.id, { removeClone: true })
    expect(await exists(snap)).toBe(false)
    expect(await exists(path.join(home, 'snapshots', up.id))).toBe(false)
  })

  it('after a restart a dependent only waiting on another feature is not paused', async () => {
    const { up, down } = await upAndDown('p2')
    await runner.shutdown()
    const again = await load()
    const d = view(down.id, again)
    expect(d.paused).toBeUndefined()
    expect(d.tasks[0].status).toBe('blocked')
    expect(view(up.id, again).tasks[0].status).not.toBe('approved')
  })

  it('after a restart a dependent whose upstream task was approved meanwhile is paused; Resume starts it (Review Focus 2)', async () => {
    const { up, down } = await upAndDown('p2')
    const upClone = up.clone!
    await commitIn(upClone.sessionCwd, 'a.txt')
    const end = await headOf(upClone.sessionCwd)
    await runner.shutdown()
    const { tasks, gates: _g, landing: _l, ...feature } = view(up.id)
    tasks[0] = { ...tasks[0], status: 'approved', endCommit: end }
    await new FeatureStore(db).save({ ...feature, push: { target: end } }, tasks)
    const again = await load()
    const d = view(down.id, again)
    expect(d.paused).toBeDefined()
    expect(d.tasks[0].status).toBe('blocked')
    expect(createdFor(down.id, 'implementer')).toHaveLength(0)
    await again.act(down.id, { type: 'resume' })
    await liveOf(down.id, 'implementer', again)
    expect(createdFor(down.id, 'implementer')).toHaveLength(1)
    expect(view(down.id, again).tasks[0].links![0]).toMatchObject({ mode: 'snapshot', commit: end })
  })

  it('links the depended-on task\'s end commit when the push target does not contain it', async () => {
    const { up, down } = await upAndDown('p2')
    const upClone = up.clone!
    await commitIn(upClone.sessionCwd, 'a.txt')
    const end = await headOf(upClone.sessionCwd)
    await runner.shutdown()
    const { tasks, gates: _g, landing: _l, ...feature } = view(up.id)
    tasks[0] = { ...tasks[0], status: 'approved', endCommit: end }
    // A target that doesn't contain task 1's work (the clone's base): never trusted over the end commit.
    await new FeatureStore(db).save({ ...feature, push: { target: upClone.baseCommit, pushed: upClone.baseCommit } }, tasks)
    const again = await load()
    await again.act(down.id, { type: 'resume' })
    await liveOf(down.id, 'implementer', again)
    expect(view(down.id, again).tasks[0].links![0]).toMatchObject({ mode: 'snapshot', commit: end })
  })

  it('two dependents on the same upstream task both get a whole snapshot', async () => {
    offReview()
    const { up, down, upImpl } = await upAndDown('p2')
    const down2 = await plannedFeature('p2', 'Down two', [{ ...planned('d'), dependsOn: [`${up.id}/t1`] }])
    await runner.act(down2.id, { type: 'start' })
    await afterSettle(() => view(down2.id).tasks[0].status === 'blocked', 'Down two blocked')
    await finishTask(up.id, upImpl, 'a.txt')
    await liveOf(down.id)
    await liveOf(down2.id)
    for (const id of [down.id, down2.id]) {
      const p = view(id).tasks[0].links![0].path!
      expect(await fs.readFile(path.join(p, 'a.txt'), 'utf8')).toMatch(/^a\.txt\r?\n$/)
    }
  })

  it('clean-up never deletes a snapshot a link is still making', async () => {
    offReview()
    const made = gate()
    const release = gate()
    const ops: GitOps = {
      ...git,
      async snapshot(o) {
        const dir = await git.snapshot(o)
        made.open()
        await release.promise
        return dir
      },
    }
    await runner.shutdown()
    runner = await load(ops)
    const { up, down, upImpl } = await upAndDown('p2')
    const other = await runner.create('p1', 'Other', 'x')
    await finishTask(up.id, upImpl, 'a.txt')
    await made.promise
    await runner.remove(other.id, { removeClone: true }) // runs the snapshot clean-up mid-link
    release.open()
    await liveOf(down.id)
    expect(await exists(path.join(view(down.id).tasks[0].links![0].path!, 'a.txt'))).toBe(true)
  })

  it('clean-up never deletes a snapshot a link is still making, when the home is reached through a link', async () => {
    const link = path.join(path.dirname(home), `link-${path.basename(home)}`)
    await fs.symlink(home, link, 'junction')
    try {
      offReview()
      const made = gate()
      const release = gate()
      const ops: GitOps = {
        ...git,
        async snapshot(o) {
          const dir = await git.snapshot(o)
          made.open()
          await release.promise
          return dir
        },
      }
      await runner.shutdown()
      runner = await WorkflowRunner.load({ ...depsWith(ops), home: link })
      runners.push(runner)
      const { up, down, upImpl } = await upAndDown('p2')
      const other = await runner.create('p1', 'Other', 'x')
      await finishTask(up.id, upImpl, 'a.txt')
      await made.promise
      await runner.remove(other.id, { removeClone: true }) // runs the snapshot clean-up mid-link
      release.open()
      await liveOf(down.id)
      expect(await exists(path.join(view(down.id).tasks[0].links![0].path!, 'a.txt'))).toBe(true)
    } finally {
      for (const r of runners.splice(0)) await r.shutdown()
      await fs.rm(link, { force: true })
    }
  })

  it('refuses a plan that names a feature without a saved plan, or a deadlock', async () => {
    const early = await runner.create('p1', 'Early', 'x')
    const down = await runner.create('p2', 'Down', 'x')
    await tool(down.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })
    await runner.act(down.id, { type: 'plan_it' })
    const planner = await afterSettle(() => view(down.id).live?.sessionId, 'the planner')
    expect(await tool(planner, 'save_tasks', { tasks: [{ ...planned('c'), dependsOn: [`${early.id}/t1`] }] })).toEqual({
      ok: false,
      error: 'Sennit could not save these tasks:\n- Early has no saved plan yet; request a task from it later, or add the dependency once it has one.',
    })

    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const other = await plannedFeature('p2', 'Other', [{ ...planned('c'), dependsOn: [`${up.id}/t1`] }])
    const t1 = up.tasks[0]
    await expect(runner.act(up.id, {
      type: 'set_tasks', tasks: [{ id: 't1', title: t1.title, now: t1.now, want: t1.want, doneWhen: t1.doneWhen, dependsOn: [`${other.id}/t1`] }],
    })).rejects.toThrow('These tasks would wait on each other forever: Up · task 1 → Other · task 1 → Up · task 1.')
    expect(view(up.id).tasks[0].dependsOn).toEqual([])
  })

  it('refuses an edit that removes a task another feature depends on, unless confirmed (Review Focus 4)', async () => {
    const up = await plannedFeature('p1', 'Up', [planned('a'), planned('b')])
    const down = await plannedFeature('p2', 'Down', [{ ...planned('c'), dependsOn: [`${up.id}/t1`] }])
    await runner.act(down.id, { type: 'start' })
    await afterSettle(() => view(down.id).tasks[0].status === 'blocked', 'Down blocked')
    const t2 = up.tasks[1]
    const keep = [{ id: 't2', title: t2.title, now: t2.now, want: t2.want, doneWhen: t2.doneWhen }]
    await expect(runner.act(up.id, { type: 'set_tasks', tasks: keep }))
      .rejects.toThrow('Down · task 1 depends on "Task a". Confirm to remove them.')
    expect(view(up.id).tasks).toHaveLength(2)
    await runner.act(up.id, { type: 'set_tasks', tasks: keep, confirmRemove: true })
    expect(view(up.id).tasks.map((t) => t.id)).toEqual(['t2'])
    const t = await afterSettle(() => view(down.id).tasks.find((x) => x.status === 'needs_you'), 'dependency lost')
    expect(t.needsYou).toMatchObject({ reason: 'dependency_lost', detail: 'Up no longer has that task' })
  })

  it('an edit or re-plan does not ask when every dependent task is already approved or skipped', async () => {
    const now = '2026-12-08T00:00:00Z'
    const base = { projectId: 'p1', createdAt: now, updatedAt: now, specVersion: 1, tasksEdited: false, planningSessionIds: [] }
    const stored = (id: string, over: Partial<Task>) => ({
      id, order: Number(id.slice(1)), title: `Task ${id}`, now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [], status: 'waiting' as const,
      pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...over,
    })
    const store = new FeatureStore(db)
    const up = { ...base, id: 'up', title: 'Up', slug: 'up', phase: 'plan_review' as const }
    const up2 = { ...base, id: 'up2', title: 'Up two', slug: 'up-two', phase: 'plan_review' as const }
    const down = { ...base, id: 'down', title: 'Down', slug: 'down', phase: 'done' as const }
    for (const f of [up, up2]) {
      await store.create(f, '')
      await store.save(f, [stored('t1', {}), stored('t2', {})])
    }
    await store.create(down, '')
    await store.save(down, [
      stored('t1', { dependsOn: ['up/t1', 'up2/t1'], status: 'approved' }), stored('t2', { dependsOn: ['up/t1', 'up2/t1'], status: 'skipped' }),
    ])
    await runner.shutdown()
    const again = await load()
    const t2 = view('up', again).tasks[1]
    await again.act('up', { type: 'set_tasks', tasks: [{ id: 't2', title: t2.title, now: t2.now, want: t2.want, doneWhen: t2.doneWhen }] })
    expect(view('up', again).tasks.map((t) => t.id)).toEqual(['t2'])
    await again.act('up2', { type: 'replan' })
    expect(view('up2', again).phase).toBe('planning')
  })

  it('with dependencyStart ask, a met dependency waits for Start', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'ask', absorbChanges: 'auto', taskRequests: 'ask' }
    const { up, down, upImpl } = await upAndDown('p2')
    await finishTask(up.id, upImpl, 'a.txt')
    await afterSettle(() => featureAttention(view(down.id))?.kind === 'start_ready', 'start ready')
    expect(featureAttention(view(down.id))).toEqual({ kind: 'start_ready', taskId: 't1' })
    expect(createdFor(down.id, 'implementer')).toHaveLength(0)
    await runner.act(down.id, { type: 'start_task', taskId: 't1' })
    await liveOf(down.id)
    expect(createdFor(down.id, 'implementer')).toHaveLength(1)
  })

  it('removes snapshots no task uses any more', async () => {
    const orphan = path.join(home, 'snapshots', 'x', 'y')
    const used = path.join(home, 'snapshots', 'u', 'v')
    for (const dir of [orphan, used]) {
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(path.join(dir, 'f.txt'), 'f')
    }
    const now = '2026-12-08T00:00:00Z'
    const feature = {
      id: 'stored', projectId: 'p1', title: 'Stored', slug: 'stored', createdAt: now, updatedAt: now,
      phase: 'plan_review' as const, specVersion: 1, tasksEdited: false, planningSessionIds: [],
    }
    const task = {
      id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: ['u/t1'], status: 'waiting' as const,
      pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
      links: [{ ref: 'u/t1', mode: 'snapshot' as const, commit: 'v', upstreamTitle: 'U', upstreamBranch: 'sennit/u', path: used }],
    }
    const store = new FeatureStore(db)
    await store.create(feature, '')
    await store.save(feature, [task])
    await load()
    expect(await exists(orphan)).toBe(false)
    expect(await exists(used)).toBe(true)
  })

  it('a linked snapshot survives a restart under another spelling of the home', async () => {
    const link = `${home}-link`
    await fs.symlink(home, link, 'junction')
    try {
      const used = path.join(home, 'snapshots', 'u', 'v')
      await fs.mkdir(used, { recursive: true })
      await fs.writeFile(path.join(used, 'f.txt'), 'f')
      const now = '2026-12-08T00:00:00Z'
      const feature = {
        id: 'stored', projectId: 'p1', title: 'Stored', slug: 'stored', createdAt: now, updatedAt: now,
        phase: 'plan_review' as const, specVersion: 1, tasksEdited: false, planningSessionIds: [],
      }
      const task = {
        id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: ['u/t1'], status: 'waiting' as const,
        pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
        // recorded when the home was reached through the link
        links: [{ ref: 'u/t1', mode: 'snapshot' as const, commit: 'v', upstreamTitle: 'U', upstreamBranch: 'sennit/u', path: path.join(link, 'snapshots', 'u', 'v') }],
      }
      const store = new FeatureStore(db)
      await store.create(feature, '')
      await store.save(feature, [task])
      await load() // now started with the real spelling
      expect(await exists(used)).toBe(true)
    } finally {
      await fs.rm(link, { force: true })
    }
  })

  it('a stored link whose path cannot be resolved does not stop the runner loading', async () => {
    // Two links pointing at each other: resolving a path through them fails with ELOOP, not ENOENT, on every OS.
    const a = path.join(home, 'loop-a')
    const b = path.join(home, 'loop-b')
    await fs.symlink(b, a, 'junction')
    await fs.symlink(a, b, 'junction')
    try {
      const orphan = path.join(home, 'snapshots', 'x', 'y')
      await fs.mkdir(orphan, { recursive: true })
      await fs.writeFile(path.join(orphan, 'f.txt'), 'f')
      const now = '2026-12-08T00:00:00Z'
      const feature = {
        id: 'stored', projectId: 'p1', title: 'Stored', slug: 'stored', createdAt: now, updatedAt: now,
        phase: 'plan_review' as const, specVersion: 1, tasksEdited: false, planningSessionIds: [],
      }
      const task = {
        id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: ['u/t1'], status: 'waiting' as const,
        pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
        links: [{ ref: 'u/t1', mode: 'snapshot' as const, commit: 'v', upstreamTitle: 'U', upstreamBranch: 'sennit/u', path: path.join(a, 'snapshots', 'u', 'v') }],
      }
      const store = new FeatureStore(db)
      await store.create(feature, '')
      await store.save(feature, [task])
      await expect(load()).resolves.toBeInstanceOf(WorkflowRunner)
      expect(await exists(orphan)).toBe(false) // the clean-up still ran
    } finally {
      await fs.rm(a, { force: true })
      await fs.rm(b, { force: true })
    }
  })

  it('an edit that drops a blocked task\'s dependency starts the task', async () => {
    const { down } = await upAndDown('p2')
    const t = down.tasks[0]
    await runner.act(down.id, { type: 'set_tasks', tasks: [{ id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, dependsOn: [] }] })
    await liveOf(down.id)
    expect(view(down.id).tasks[0]).toMatchObject({ status: 'implementing', dependsOn: [] })
    expect(view(down.id).tasks[0].startCommit).toBeDefined()
  })

  it('an edit that deletes a blocked task starts the next one', async () => {
    const { down } = await upAndDown('p2')
    await runner.act(down.id, { type: 'set_tasks', tasks: [{ title: 'Other', now: 'n', want: 'w', doneWhen: 'd' }] })
    await liveOf(down.id)
    expect(view(down.id).tasks.map((x) => x.status)).toEqual(['implementing'])
  })

  it('an approved task\'s dependency on a deleted feature does not lock out edits', async () => {
    offReview()
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    await runner.act(up.id, { type: 'start' })
    const upImpl = await liveOf(up.id)
    const down = await plannedFeature('p2', 'Down', [{ ...planned('c'), dependsOn: [`${up.id}/t1`] }, planned('d')])
    await runner.act(down.id, { type: 'start' })
    await afterSettle(() => view(down.id).tasks[0].status === 'blocked', 'Down blocked')
    await finishTask(up.id, upImpl, 'a.txt')
    const downImpl = await liveOf(down.id)
    await finishTask(down.id, downImpl, 'c.txt')
    await afterSettle(() => view(down.id).tasks[0].status === 'approved', 'Down task 1 approved')
    await runner.remove(up.id, { removeClone: true })
    const [t1, t2] = view(down.id).tasks
    const same = (t: Task) => ({ id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, areas: t.areas, dependsOn: t.dependsOn })
    await runner.act(down.id, { type: 'set_tasks', tasks: [same(t1), same(t2), { title: 'Added', now: 'n', want: 'w', doneWhen: 'd' }] })
    expect(view(down.id).tasks.map((t) => t.title)).toEqual([t1.title, t2.title, 'Added'])
  })

  it('a leak taken out by a later commit passes', async () => {
    const { f, clone } = await toImplementer()
    const file = path.join(clone.sessionCwd, 'link.txt')
    await fs.writeFile(file, path.join(home, 'snapshots', 'x'))
    await run('git', ['add', 'link.txt'], { cwd: clone.sessionCwd })
    await run('git', [...commitArgs, '-m', 'link'], { cwd: clone.sessionCwd })
    await fs.writeFile(file, 'no link here\n')
    await run('git', ['add', 'link.txt'], { cwd: clone.sessionCwd })
    await run('git', [...commitArgs, '-m', 'unlink'], { cwd: clone.sessionCwd })
    expect(await tool('s3', 'finish_task', { summary: 'did it' })).toEqual({ ok: true, text: FINISHED_REPLY })
    expect(view(f.id).tasks[0].status).not.toBe('needs_you')
  })

  it('a Retry after a committed local link still checks the task\'s whole change', async () => {
    const { f, clone } = await toImplementer()
    await fs.writeFile(path.join(clone.sessionCwd, 'link.txt'), path.join(home, 'snapshots', 'x'))
    await run('git', ['add', 'link.txt'], { cwd: clone.sessionCwd })
    await run('git', [...commitArgs, '-m', 'link'], { cwd: clone.sessionCwd })
    const leak = LINK_LEAK(path.resolve(home))
    expect(await tool('s3', 'finish_task', { summary: 'did it' })).toEqual({ ok: false, error: leak })
    expect(await tool('s3', 'finish_task', { summary: 'did it' })).toEqual({ ok: true, text: HANDED_TO_PERSON })
    expect(view(f.id).tasks[0].needsYou?.reason).toBe('local_link_committed')
    await runner.act(f.id, { type: 'retry', taskId: 't1' })
    await expectLive(f.id, 's4')
    expect(await tool('s4', 'finish_task', { summary: 'did it' })).toEqual({ ok: false, error: leak })
  })

  it('a task whose commits name a path into Sennit\'s folders is asked to take it out', async () => {
    const { f, clone } = await toImplementer()
    await fs.writeFile(path.join(clone.sessionCwd, 'link.txt'), path.join(home, 'snapshots', 'x'))
    await run('git', ['add', 'link.txt'], { cwd: clone.sessionCwd })
    await run('git', [...commitArgs, '-m', 'link'], { cwd: clone.sessionCwd })
    expect(await tool('s3', 'finish_task', { summary: 'did it' })).toEqual({ ok: false, error: LINK_LEAK(path.resolve(home)) })
    expect(view(f.id).tasks[0].status).toBe('implementing')
  })

  /** Loads a runner whose home is given through a link to the real one, has it reach an implementer, commits `text`. */
  async function leakThroughLink(text: (link: string) => string): Promise<{ link: string; reply: unknown; featureId: string }> {
    // Not `${home}-link`: the real home must not be a prefix of the link's spelling, or either needle would match.
    const link = path.join(path.dirname(home), `link-${path.basename(home)}`)
    await fs.symlink(home, link, 'junction')
    cleanups.push(async () => {
      for (const r of runners.splice(0)) await r.shutdown()
      await fs.rm(link, { force: true })
    })
    await runner.shutdown()
    runner = await WorkflowRunner.load({ ...depsWith(), home: link })
    runners.push(runner)
    const { f, clone } = await toImplementer()
    await fs.writeFile(path.join(clone.sessionCwd, 'link.txt'), text(link))
    await run('git', ['add', 'link.txt'], { cwd: clone.sessionCwd })
    await run('git', [...commitArgs, '-m', 'link'], { cwd: clone.sessionCwd })
    return { link, reply: await tool('s3', 'finish_task', { summary: 'did it' }), featureId: f.id }
  }

  it('the leak check catches a committed real-path occurrence when the home is reached through a link', async () => {
    const { reply, featureId } = await leakThroughLink(() => path.join(home, 'snapshots', 'x'))
    expect(reply).toEqual({ ok: false, error: LINK_LEAK(home) })
    expect(view(featureId).tasks[0].status).toBe('implementing')
  })

  it('the leak check catches a committed occurrence of the home as typed, when that spelling is a link', async () => {
    const { link, reply, featureId } = await leakThroughLink((l) => path.join(l, 'snapshots', 'x'))
    expect(reply).toEqual({ ok: false, error: LINK_LEAK(link) })
    expect(view(featureId).tasks[0].status).toBe('implementing')
  })
})

describe('homeNeedles', () => {
  it('keeps the typed spelling beside the real one, when they differ', () => {
    expect(homeNeedles('/real/.sennit', 'linux', '/typed/.sennit')).toEqual(['/real/.sennit', '/typed/.sennit'])
    expect(homeNeedles('/real/.sennit', 'linux', '/real/.sennit')).toEqual(['/real/.sennit'])
    expect(homeNeedles('C:\\real', 'win32', 'S:\\typed')).toEqual(['C:\\real', 'C:/real', 'S:\\typed', 'S:/typed'])
  })

  it('has both slash styles on Windows, and only the path itself elsewhere', () => {
    expect(homeNeedles('C:\\Users\\x\\.sennit', 'win32')).toEqual(['C:\\Users\\x\\.sennit', 'C:/Users/x/.sennit'])
    expect(homeNeedles('/home/x/.sennit', 'linux')).toEqual(['/home/x/.sennit'])
    expect(homeNeedles('/Users/x/.sennit', 'darwin')).toEqual(['/Users/x/.sennit'])
  })
})

describe('landingNotes', () => {
  const link = (o: Partial<TaskLink>): TaskLink => ({ ref: 'u/t1', mode: 'stack', commit: 'aaaaaaaaaa', upstreamTitle: 'Up', upstreamBranch: 'sennit/up', ...o })
  const task = (order: number, links: TaskLink[]) => ({ order, links }) as Task

  it('gives one note per upstream branch, the newest commit winning, in task order', () => {
    expect(landingNotes([
      task(2, [link({ commit: 'bbbbbbbbbb', mode: 'snapshot', submodule: 'vendor/up' }), link({ upstreamBranch: 'sennit/other', upstreamTitle: 'Other' })]),
      task(1, [link({})]),
    ])).toEqual([
      { kind: 'snapshot', featureId: 'u', title: 'Up', branch: 'sennit/up' },
      { kind: 'submodule', submodule: 'vendor/up', commit: 'bbbbbbbbbb', branch: 'sennit/up' },
      { kind: 'stack', branch: 'sennit/other' },
    ])
    expect(landingNotes([task(1, [])])).toEqual([])
  })

  it('carries the upstream feature id, for the web to name it', () => {
    expect(landingNotes([task(1, [link({ ref: 'f9/t2', mode: 'snapshot', upstreamTitle: 'Add the query option' })])]))
      .toEqual([{ kind: 'snapshot', featureId: 'f9', title: 'Add the query option', branch: 'sennit/up' }])
  })
})

describe('WorkflowRunner: tools that see other features', { timeout: 60_000 }, () => {
  it('list_features and read_feature give refs for dependsOn and changed files', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
    const up = await plannedFeature('p1', 'Up', [planned('a'), planned('b')])
    await runner.act(up.id, { type: 'start' })
    const upImpl = await liveOf(up.id)
    await finishTask(up.id, upImpl, 'a.txt')
    const down = await runner.create('p2', 'Down', 'x')
    expect(await tool(down.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    const listed = await tool(down.requirementsSessionId!, 'list_features', {})
    expect(listed.ok).toBe(true)
    expect(JSON.parse((listed as { text: string }).text)).toEqual([
      { id: up.id, project: 'repo', projectPath: repo, title: 'Up', phase: 'running', progress: expect.stringMatching(/^task 2\/2 · /) },
    ])
    await runner.act(down.id, { type: 'plan_it' })
    const planner = await afterSettle(() => view(down.id).live?.sessionId, 'the planner of Down')
    const r = await tool(planner, 'read_feature', { featureId: up.id })
    expect(r.ok).toBe(true)
    const read = JSON.parse((r as { text: string }).text)
    expect(read).toMatchObject({ id: up.id, project: 'repo', title: 'Up', phase: 'running', spec: '# Spec' })
    expect(read.tasks[0]).toMatchObject({ ref: `${up.id}/t1`, title: 'Task a', status: 'approved', summary: 'did a.txt' })
    expect(read.changedFiles).toEqual(['a.txt'])
    expect(await tool(planner, 'read_feature', { featureId: 'nope' }))
      .toEqual({ ok: false, error: 'Sennit has no feature with that id. Call list_features.' })
  })

  it('register_link keeps the file out of git, and finish_task passes the clean check', async () => {
    const { f, clone } = await toImplementer()
    await fs.writeFile(path.join(clone.sessionCwd, 'go.work'), 'use ./x\n')
    expect(await tool('s3', 'register_link', { paths: ['go.work'] })).toEqual({ ok: true, text: 'Registered 1 link file(s). Sennit keeps them out of git.' })
    expect(await finishTask(f.id, 's3', 'a.txt')).toMatch(/^[0-9a-f]{40}$/)
    expect(view(f.id).tasks[0].status).not.toBe('implementing')
  })

  it('register_link refuses tracked files, outside paths and sessions that are not live', async () => {
    await toImplementer()
    expect(await tool('s3', 'register_link', { paths: ['readme.txt'] })).toMatchObject({ ok: false, error: expect.stringMatching(/^readme\.txt is tracked/) })
    expect(await tool('s3', 'register_link', { paths: ['../x'] })).toMatchObject({ ok: false, error: '../x is outside the clone.' })
    expect(await tool('s2', 'register_link', { paths: ['go.work'] })).toMatchObject({ ok: false })
  })

  it('register_link resolves paths against the session folder when the project is a subfolder', async () => {
    await fs.mkdir(path.join(repo, 'sub'))
    await fs.writeFile(path.join(repo, 'sub', 'keep.txt'), 'k\n')
    await run('git', ['add', '.'], { cwd: repo })
    await run('git', [...commitArgs, '-m', 'sub'], { cwd: repo })
    project = { ...project, path: path.join(repo, 'sub') }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await expectLive(f.id, 's3')
    const { clone } = { clone: view(f.id).clone! }
    expect(clone.sessionCwd).not.toBe(clone.path)
    await fs.writeFile(path.join(clone.sessionCwd, 'go.work'), 'use ./x\n')
    expect(await tool('s3', 'register_link', { paths: ['go.work'] })).toMatchObject({ ok: true })
    expect((await run('git', ['status', '--porcelain'], { cwd: clone.sessionCwd })).stdout).not.toContain('go.work')
    expect(await tool('s3', 'register_link', { paths: ['keep.txt'] })).toMatchObject({ ok: false, error: expect.stringContaining('tracked') })
  })
})

describe('WorkflowRunner: messages between features', { timeout: 60_000 }, () => {
  const offReview = () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }
  }
  /** Settles, then the feature's last broadcast inbound that had messages: a session started since may have taken them. */
  const inboundOf = (featureId: string, what: string) =>
    afterSettle(() => events.flatMap((e) => (e.type === 'feature.updated' && e.feature.id === featureId && e.feature.inbound.length > 0 ? [e.feature.inbound] : [])).at(-1), what)

  it('an approved task sends its own files to dependents, which see them in their next session', async () => {
    offReview()
    const { up, down, upImpl } = await upAndDown('p2')
    expect(view(down.id).inbound).toEqual([])
    await finishTask(up.id, upImpl, 'a.txt')
    const inbound = await inboundOf(down.id, 'the approved message')
    expect(inbound).toHaveLength(1)
    expect(inbound[0]).toMatchObject({
      from: { featureId: up.id, title: 'Up' }, trail: [up.id],
      body: { kind: 'approved', taskId: 't1', taskTitle: 'Task a', summary: 'did a.txt', files: ['a.txt'] },
    })
    await liveOf(down.id)
    const prompt = createdFor(down.id, 'implementer')[0].prompt!
    expect(prompt).toContain('## From other features')
    expect(prompt).toContain('approved task "Task a"')
    expect(view(down.id).inbound).toEqual([])
  })

  it('a same-repo feature planning the same files gets an overlap message', async () => {
    offReview()
    const a = await plannedFeature('p1', 'A', [planned('a')])
    await runner.act(a.id, { type: 'start' })
    const aImpl = await liveOf(a.id)
    const b = await plannedFeature('p1', 'B', [{ ...planned('b'), areas: ['a.txt'] }])
    await runner.act(b.id, { type: 'start' })
    await liveOf(b.id)
    await finishTask(a.id, aImpl, 'a.txt')
    const inbound = await inboundOf(b.id, 'the overlap message')
    expect(inbound).toHaveLength(1)
    expect(inbound[0]).toMatchObject({
      from: { featureId: a.id, title: 'A' }, trail: [a.id],
      body: { kind: 'overlap', taskId: 't1', taskTitle: 'Task a', files: ['a.txt'], matches: ['task 1 "Task b" plans a.txt'] },
    })
    expect(view(a.id).inbound).toEqual([])
  })

  it('a feature in another repo hears nothing about overlaps', async () => {
    offReview()
    const a = await plannedFeature('p1', 'A', [planned('a')])
    await runner.act(a.id, { type: 'start' })
    const aImpl = await liveOf(a.id)
    const b = await plannedFeature('p2', 'B', [{ ...planned('b'), areas: ['a.txt'] }])
    await runner.act(b.id, { type: 'start' })
    await liveOf(b.id)
    await finishTask(a.id, aImpl, 'a.txt')
    await afterSettle(() => view(a.id).phase === 'done', 'A done')
    expect(view(b.id).inbound).toEqual([])
  })

  it('editing a running feature’s tasks tells its dependents', async () => {
    offReview()
    const { up, down } = await upAndDown('p2')
    const edits = view(up.id).tasks.map((t) => ({
      id: t.id, title: t.title, now: t.now, want: t.id === 't2' ? 'b exists, twice' : t.want, doneWhen: t.doneWhen, areas: t.areas, dependsOn: t.dependsOn,
    }))
    await runner.act(up.id, { type: 'set_tasks', tasks: edits })
    const inbound = await inboundOf(down.id, 'the plan_changed message')
    expect(inbound).toHaveLength(1)
    expect(inbound[0]).toMatchObject({
      from: { featureId: up.id, title: 'Up' }, trail: [up.id], body: { kind: 'plan_changed', added: [], removed: [], edited: ['Task b'] },
    })
  })

  it('announce reaches dependents only from the live implementer', async () => {
    offReview()
    const { up, down, upImpl } = await upAndDown('p2')
    expect(await tool(upImpl, 'announce', { summary: 'The export now streams.' })).toEqual({ ok: true, text: 'Sent to 1 feature(s).' })
    expect(view(down.id).inbound).toMatchObject([{ from: { featureId: up.id }, body: { kind: 'announce', taskId: 't1', summary: 'The export now streams.' } }])
    await finishTask(up.id, upImpl, 'a.txt')
    await afterSettle(() => { const s = view(up.id).live?.sessionId; return s !== undefined && s !== upImpl }, 'the next implementer of Up')
    expect(await tool(upImpl, 'announce', { summary: 'Late news.' })).toEqual({ ok: false, error: NOT_LIVE })
  })

  it('announce with no dependents sends nothing', async () => {
    const { f } = await toImplementer()
    expect(await tool('s3', 'announce', { summary: 'Hello.' })).toEqual({ ok: true, text: 'No other feature depends on this one; nothing was sent.' })
    expect(view(f.id).inbound).toEqual([])
  })

  it('read_feature lists only the feature’s own changed files, not stacked upstream ones', async () => {
    offReview()
    await setIdentity(repo)
    const { up, down, upImpl } = await upAndDown('p1')
    await finishTask(up.id, upImpl, 'a.txt')
    const downImpl = await liveOf(down.id)
    await finishTask(down.id, downImpl, 'c.txt')
    await afterSettle(() => view(down.id).tasks[0].status === 'approved', 'Down task approved')
    const r = await tool(view(up.id).planningSessionIds[0], 'read_feature', { featureId: down.id })
    expect(r.ok).toBe(true)
    expect(JSON.parse((r as { text: string }).text).changedFiles).toEqual(['c.txt'])
  })

  it('the planner sees other work in the same repo', async () => {
    const a = await plannedFeature('p1', 'A', [{ ...planned('a'), areas: ['src/export.ts'] }])
    await runner.act(a.id, { type: 'start' })
    await liveOf(a.id)
    const b = await runner.create('p1', 'B', 'x')
    expect(await tool(b.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    await runner.act(b.id, { type: 'plan_it' })
    await afterSettle(() => view(b.id).live?.sessionId, 'the planner of B')
    const prompt = createdFor(b.id, 'planning')[0].prompt!
    expect(prompt).toContain('## Other work in this repo')
    expect(prompt).toContain('- A (running). Plans: src/export.ts. Changed so far: nothing.')
  })

  it("the reviewer is told what other features told the task's implementer", async () => {
    offReview()
    settings.workflow.gates.taskReview = 'agent'
    settings.workflow.projects = { p1: { gates: { taskReview: 'off' } } }
    const { up, down, upImpl } = await upAndDown('p2')
    await finishTask(up.id, upImpl, 'a.txt')
    const downImpl = await liveOf(down.id)
    expect(createdFor(down.id, 'implementer')[0].prompt).toContain('approved task "Task a"')
    await finishTask(down.id, downImpl, 'c.txt')
    await liveOf(down.id, 'reviewer')
    const prompt = createdFor(down.id, 'reviewer')[0].prompt!
    expect(prompt).toContain('## What the implementer was told by other features')
    expect(prompt).toContain('approved task "Task a"')
  })

  it('a new spec version on a feature others depend on tells them, with the version', async () => {
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const down = await plannedFeature('p2', 'Down', [{ ...planned('c'), dependsOn: [`${up.id}/t1`] }])
    await runner.act(up.id, { type: 'back_to_requirements' })
    expect(await tool(up.requirementsSessionId!, 'save_spec', { markdown: '# Spec 2' })).toMatchObject({ ok: true })
    const inbound = await inboundOf(down.id, 'the plan_changed message')
    expect(inbound).toMatchObject([{ from: { featureId: up.id }, body: { kind: 'plan_changed', added: [], removed: [], edited: [], specVersion: 2 } }])
  })

  it('an approved task whose files git cannot read is still sent, with no files', async () => {
    offReview()
    const ops: GitOps = { ...git, async changedFiles() { throw new Error('git is busy') } }
    await runner.shutdown()
    runner = await load(ops)
    const { up, down, upImpl } = await upAndDown('p2')
    await finishTask(up.id, upImpl, 'a.txt')
    const inbound = await inboundOf(down.id, 'the approved message')
    expect(inbound).toMatchObject([{ from: { featureId: up.id }, body: { kind: 'approved', taskId: 't1', files: [] } }])
  })

  it('a session start a newer one replaced marks no message delivered; the live one does', async () => {
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const down = await plannedFeature('p2', 'Down', [{ ...planned('c'), dependsOn: [`${up.id}/t1`] }])
    await runner.act(up.id, { type: 'back_to_requirements' })
    await tool(up.requirementsSessionId!, 'save_spec', { markdown: '# Spec 2' })
    const [m] = await inboundOf(down.id, 'the plan_changed message')
    const g = gate()
    fake.hold = g.promise // keeps the first planner's session from existing yet
    await runner.act(down.id, { type: 'replan' })
    await fake.holding(1) // the first replacement planner asked for
    await runner.act(down.id, { type: 'replan' })
    await fake.holding(2) // the second replacement planner asked for
    expect(createdFor(down.id, 'planning')).toHaveLength(3)
    // Both were handed the message.
    for (const p of createdFor(down.id, 'planning').slice(1)) expect(p.prompt).toContain('## From other features')
    g.open()
    fake.hold = undefined
    const live = await afterSettle(() => view(down.id).live?.sessionId, 'the newer planner of Down')
    await afterSettle(() => view(down.id).planningSessionIds.length === 2 && view(down.id).planningSessionIds, 'the newer planner recorded')
    const row = db.prepare('SELECT delivered_session FROM message_recipients WHERE message_id = ? AND feature_id = ?').get(m.id, down.id) as { delivered_session: string | null }
    expect(row.delivered_session).toBe(live)
    expect(view(down.id).inbound).toEqual([])
  })

  it("a remote that git failed to read once is read again: two clones of one remote are one repo", async () => {
    let failNext = false
    const ops: GitOps = {
      ...git,
      async remoteUrl() {
        if (failNext) {
          failNext = false
          throw new Error('git is busy')
        }
        return 'https://example.invalid/one.git'
      },
    }
    await runner.shutdown()
    runner = await load(ops)
    const a = await plannedFeature('p1', 'A', [{ ...planned('a'), areas: ['src/export.ts'] }])
    await runner.act(a.id, { type: 'start' })
    await liveOf(a.id)
    const b = await runner.create('p2', 'B', 'x')
    expect(await tool(b.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    failNext = true
    await runner.act(b.id, { type: 'plan_it' })
    const first = await liveOf(b.id, 'planning')
    expect(failNext).toBe(false)
    expect(createdFor(b.id, 'planning')[0].prompt).not.toContain('## Other work in this repo')
    await runner.act(b.id, { type: 'replan' })
    await afterSettle(() => { const s = view(b.id).live?.sessionId; return s !== first && s }, 'a new planner of B')
    expect(createdFor(b.id, 'planning')[1].prompt).toContain('- A (running). Plans: src/export.ts. Changed so far: nothing.')
  })
})

describe('WorkflowRunner: assessors', { timeout: 60_000 }, () => {
  const gates = (absorbChanges: 'auto' | 'ask') => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges, taskRequests: 'ask' }
  }
  /** The feature's running assessor session, once it has started (other than `not`). */
  const assessorOf = (featureId: string, r: WorkflowRunner = runner, not?: string) =>
    afterSettle(() => {
      const a = view(featureId, r).assessor
      return a?.status === 'running' && a.sessionId !== not && a.sessionId
    }, `the assessor of ${featureId}`)
  /** Down (p2) runs its implementer on t1; its t2 waits on Up/t1. Up's implementer announces, and Down's assessor starts. */
  async function announced() {
    const { up, down, upImpl } = await upAndDown('p2', [planned('first')])
    const downImpl = await liveOf(down.id)
    expect(await tool(upImpl, 'announce', { summary: 'The export now streams.' })).toEqual({ ok: true, text: 'Sent to 1 feature(s).' })
    const assessor = await assessorOf(down.id)
    return { up, down: view(down.id), upImpl, downImpl, assessor }
  }

  it('an announcement starts one assessor on a running dependent, beside its implementer', async () => {
    gates('auto')
    const { up, down, downImpl } = await announced()
    const made = createdFor(down.id, 'assessor')
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({
      projectId: 'p2', cwd: down.clone!.sessionCwd, title: 'Down · assessor', workflow: { featureId: down.id, role: 'assessor', kind: 'assessor' },
    })
    expect(view(down.id).live).toMatchObject({ kind: 'implementer', sessionId: downImpl })
    expect(made[0].prompt).toContain('## Messages')
    expect(made[0].prompt).toContain(`Up (feature ${up.id}): The export now streams.`)
    expect(made[0].prompt).toContain('## Running now')
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
  })

  it('an absorbed report edits the waiting task, records the call and queues a message for the running session', async () => {
    gates('auto')
    const { down, downImpl, assessor } = await announced()
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', calls: [{ text: 'Task c uses Execute now.', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'uses Execute' }],
      reasoning: 'A small change.', tellRunning: 'x',
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const v = view(down.id)
    expect(v.tasks.find((t) => t.id === 't2')!.now).toBe('uses Execute')
    expect(v.calls![0]).toMatchObject({ text: 'Task c uses Execute now.', taskId: 't2', sessionId: assessor })
    expect(v.assessor).toBeUndefined()
    expect(fake.sent).toContainEqual([downImpl, TELL_RUNNING('x'), 'later'])
    // The batch is done: nothing is assessed again, and a second report is refused.
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
    expect(await tool(assessor, 'report_assessment', { result: 'absorbed', reasoning: 'again' })).toEqual({ ok: false, error: NOT_LIVE })
  })

  it('edits that would break the plan go back to the assessor', async () => {
    gates('auto')
    const { down, assessor } = await announced()
    const r = await tool(assessor, 'report_assessment', {
      result: 'absorbed', calls: [{ text: 'Change the running task.' }], taskEdits: [{ id: 't1', now: 'other' }], reasoning: 'x',
    })
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('out of date') })
    expect((r as { error: string }).error.startsWith('Sennit could not apply these edits:\n- ')).toBe(true)
    expect(view(down.id).assessor).toMatchObject({ status: 'running', sessionId: assessor })
    expect(await tool(assessor, 'report_assessment', { result: 'absorbed', requests: [{ messageId: 1, size: 'small', note: 'n' }] }))
      .toEqual({ ok: false, error: 'Message 1 is not a task request in this batch.' })
  })

  it("an assessor's plan change never starts an assessor back on the feature it came from (Review Focus 2)", async () => {
    gates('auto')
    const a = await plannedFeature('p1', 'A', [planned('a1'), planned('a2')])
    const b = await plannedFeature('p2', 'B', [planned('b1'), { ...planned('b2'), dependsOn: [`${a.id}/t1`] }])
    const edits = view(a.id).tasks.map((t) => ({
      id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, areas: t.areas, dependsOn: t.id === 't2' ? [`${b.id}/t1`] : t.dependsOn,
    }))
    await runner.act(a.id, { type: 'set_tasks', tasks: edits })
    await runner.act(a.id, { type: 'start' })
    await runner.act(b.id, { type: 'start' })
    const aImpl = await liveOf(a.id)
    await liveOf(b.id)
    expect(await tool(aImpl, 'announce', { summary: 'A news.' })).toEqual({ ok: true, text: 'Sent to 1 feature(s).' })
    const bAssessor = await assessorOf(b.id)
    expect(await tool(bAssessor, 'report_assessment', {
      result: 'absorbed', calls: [{ text: 'b2 follows A.', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'follows A' }], reasoning: 'small',
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const inbound = await afterSettle(() => view(a.id).inbound.find((m) => m.body.kind === 'plan_changed'), 'the plan change at A')
    expect(inbound.trail).toEqual([a.id, b.id])
    await settle()
    expect(createdFor(a.id, 'assessor')).toHaveLength(0)
    expect(view(a.id).assessor).toBeUndefined()
  })

  it('a card accepted after its task started is refused and stays (Review Focus 4)', async () => {
    gates('ask')
    const { down, upImpl } = await upAndDown('p2', [planned('first'), planned('second')])
    const downImpl = await liveOf(down.id)
    expect(await tool(upImpl, 'announce', { summary: 'The export now streams.' })).toMatchObject({ ok: true })
    const assessor = await assessorOf(down.id)
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', calls: [{ text: 'second gets later.', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'later' }], reasoning: 'small',
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const ask = view(down.id).asks![0]
    expect(ask).toMatchObject({ kind: 'apply_calls', edits: [{ id: 't2', now: 'later' }] })
    expect(view(down.id).tasks.find((t) => t.id === 't2')!.now).toBe('nothing')
    await finishTask(down.id, downImpl, 'first.txt')
    await afterSettle(() => view(down.id).tasks.find((t) => t.id === 't2')!.status === 'implementing', 'second implementing')
    await expect(runner.act(down.id, { type: 'answer_ask', askId: ask.id, answer: 'accept' })).rejects.toThrow(/out of date/)
    expect(view(down.id).asks).toEqual([ask])
  })

  it('an accepted card applies its edits and calls; a declined one only goes', async () => {
    gates('ask')
    const { up, down, upImpl, assessor } = await announced()
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', calls: [{ text: 'c gets later.', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'later' }], reasoning: 'small',
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const ask = view(down.id).asks![0]
    await runner.act(down.id, { type: 'answer_ask', askId: ask.id, answer: 'accept' })
    let v = view(down.id)
    expect(v.asks).toEqual([])
    expect(v.tasks.find((t) => t.id === 't2')!.now).toBe('later')
    expect(v.calls).toMatchObject([{ text: 'c gets later.', taskId: 't2' }])
    expect(await tool(upImpl, 'announce', { summary: 'More news.' })).toMatchObject({ ok: true })
    const second = await assessorOf(down.id, runner, assessor)
    expect(await tool(second, 'report_assessment', {
      result: 'escalate', taskEdits: [{ id: 't2', now: 'much later' }], reasoning: 'big', suggestion: 'Re-plan c.',
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const esc = view(down.id).asks![0]
    expect(esc).toMatchObject({ kind: 'escalation', senders: ['Up'], from: [{ featureId: up.id, title: 'Up' }], suggestion: 'Re-plan c.' })
    await runner.act(down.id, { type: 'answer_ask', askId: esc.id, answer: 'decline' })
    v = view(down.id)
    expect(v.asks).toEqual([])
    expect(v.tasks.find((t) => t.id === 't2')!.now).toBe('later')
    await expect(runner.act(down.id, { type: 'answer_ask', askId: esc.id, answer: 'accept' })).rejects.toThrow('That card is no longer open.')
  })

  it('after a restart no assessor starts on its own; Resume starts one (Review Focus 3)', async () => {
    gates('auto')
    const { up, down, assessor } = await announced()
    const ids = view(down.id).assessor!.messageIds
    await runner.shutdown()
    const again = await load()
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
    expect(view(down.id, again).assessor).toBeUndefined()
    expect(view(down.id, again).paused).toBeDefined()
    await again.act(down.id, { type: 'resume' })
    await assessorOf(down.id, again, assessor)
    expect(createdFor(down.id, 'assessor')).toHaveLength(2)
    expect(view(down.id, again).assessor!.messageIds).toEqual(ids)
    expect(createdFor(down.id, 'assessor')[1].prompt).toContain(`Up (feature ${up.id}): The export now streams.`)
  })

  it('a failed assessor needs you and Retry runs it again', async () => {
    gates('auto')
    const { down, assessor } = await announced()
    const ids = view(down.id).assessor!.messageIds
    runner.observe({ type: 'session.updated', session: { ...fake.get(assessor)!, state: 'error', error: 'Claude exited' } })
    await afterSettle(() => view(down.id).assessor?.status === 'failed', 'the assessor failed')
    expect(featureAttention(view(down.id))).toEqual({ kind: 'needs_you', reason: 'assessor_failed' })
    expect(view(down.id).live?.kind).toBe('implementer')
    await runner.act(down.id, { type: 'retry' })
    const next = await assessorOf(down.id, runner, assessor)
    expect(createdFor(down.id, 'assessor')).toHaveLength(2)
    expect(view(down.id).assessor!.messageIds).toEqual(ids)
    expect(await tool(next, 'report_assessment', { result: 'absorbed', reasoning: 'nothing to do' })).toEqual({ ok: true, text: ASSESSED_REPLY })
  })

  it('Dismiss drops a failed assessor; its messages wait for the next assessment, which takes them along', async () => {
    gates('auto')
    const { down, upImpl, assessor } = await announced()
    const ids = view(down.id).assessor!.messageIds
    runner.observe({ type: 'session.updated', session: { ...fake.get(assessor)!, state: 'error', error: 'Claude exited' } })
    await afterSettle(() => view(down.id).assessor?.status === 'failed', 'the assessor failed')
    await runner.act(down.id, { type: 'dismiss_assessor' })
    expect(view(down.id).assessor).toBeUndefined()
    expect(featureAttention(view(down.id))?.reason).not.toBe('assessor_failed')
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
    expect(await tool(upImpl, 'announce', { summary: 'It is faster too.' })).toEqual({ ok: true, text: 'Sent to 1 feature(s).' })
    await assessorOf(down.id, runner, assessor)
    const batch = view(down.id).assessor!.messageIds
    expect(batch).toHaveLength(ids.length + 1)
    expect(batch.slice(0, ids.length)).toEqual(ids)
    const prompt = createdFor(down.id, 'assessor')[1].prompt!
    expect(prompt).toContain('The export now streams.')
    expect(prompt).toContain('It is faster too.')
  })

  it('messages that arrive while an assessor runs get a second batch once it reports', async () => {
    gates('auto')
    const { down, upImpl, assessor } = await announced()
    const first = view(down.id).assessor!.messageIds
    expect(await tool(upImpl, 'announce', { summary: 'It is faster too.' })).toEqual({ ok: true, text: 'Sent to 1 feature(s).' })
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
    expect(view(down.id).assessor!.messageIds).toEqual(first)
    expect(await tool(assessor, 'report_assessment', { result: 'absorbed', reasoning: 'nothing to do' })).toEqual({ ok: true, text: ASSESSED_REPLY })
    await assessorOf(down.id, runner, assessor)
    const second = view(down.id).assessor!.messageIds
    expect(second).toHaveLength(1)
    expect(first).not.toContain(second[0])
    const prompt = createdFor(down.id, 'assessor')[1].prompt!
    expect(prompt).toContain('It is faster too.')
    expect(prompt).not.toContain('The export now streams.')
  })

  it('a failed assessor survives a restart with its messages still claimed; Retry assesses them once', async () => {
    gates('auto')
    const { down, assessor } = await announced()
    const ids = view(down.id).assessor!.messageIds
    runner.observe({ type: 'session.updated', session: { ...fake.get(assessor)!, state: 'error', error: 'Claude exited' } })
    await afterSettle(() => view(down.id).assessor?.status === 'failed', 'the assessor failed')
    await runner.shutdown()
    const again = await load()
    expect(view(down.id, again).assessor).toMatchObject({ status: 'failed', messageIds: ids })
    expect(featureAttention(view(down.id, again))).toEqual({ kind: 'needs_you', reason: 'assessor_failed' })
    await again.act(down.id, { type: 'resume' })
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(1)
    await again.act(down.id, { type: 'retry' })
    const next = await assessorOf(down.id, again, assessor)
    expect(view(down.id, again).assessor!.messageIds).toEqual(ids)
    expect(await tool(next, 'report_assessment', { result: 'absorbed', reasoning: 'nothing to do' }, again)).toEqual({ ok: true, text: ASSESSED_REPLY })
    await settle()
    expect(createdFor(down.id, 'assessor')).toHaveLength(2)
    expect(view(down.id, again).assessor).toBeUndefined()
  })

  it('remove takes the assessor sessions with it', async () => {
    gates('auto')
    const { down, assessor } = await announced()
    await runner.remove(down.id, { removeClone: true })
    expect(fake.removed).toContain(assessor)
  })
})

describe('WorkflowRunner: task requests between features', { timeout: 60_000 }, () => {
  const gates = (taskRequests: 'auto' | 'ask' = 'ask') => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests }
  }
  const assessorOf = (featureId: string) =>
    afterSettle(() => {
      const a = view(featureId).assessor
      return a?.status === 'running' && a.sessionId
    }, `the assessor of ${featureId}`)
  const proposed = { title: 'Add option', now: 'There is no option.', want: 'An option.', doneWhen: 'The option works.', areas: ['src/option.ts'] }
  const askOf = (featureId: string, kind: string) =>
    afterSettle(() => view(featureId).asks?.find((k) => k.kind === kind), `a ${kind} card on ${featureId}`)
  const downTask = (id: string) => view(id).tasks.find((t) => t.id === 't1')!

  /** Up (p1, task a) runs its implementer; Down (p2, task c) runs its implementer, which requests a task from Up. */
  async function requested(o: { upTasks?: unknown[]; startUp?: boolean } = {}) {
    const up = await plannedFeature('p1', 'Up', o.upTasks ?? [planned('a')])
    let upImpl: string | undefined
    if (o.startUp !== false) {
      await runner.act(up.id, { type: 'start' })
      upImpl = await liveOf(up.id)
    }
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    expect(await tool(downImpl, 'request_task', { featureId: up.id, task: proposed, why: 'Down needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    return { up: view(up.id), down: view(down.id), upImpl, downImpl }
  }
  /** Down's implementer finishes for now, with nothing committed: its task parks. */
  async function park(downId: string, downImpl: string) {
    expect(await tool(downImpl, 'finish_task', { summary: 'Half done; waits on the option.' })).toEqual({ ok: true, text: PARKED_REPLY })
    expect(downTask(downId).status).toBe('blocked')
  }

  it('an implementer requests a task: it parks, the target gets a card, Accept adds the task and the requester resumes once it is approved', async () => {
    gates('ask')
    const { up, down, upImpl, downImpl } = await requested()
    await park(down.id, downImpl)
    expect(downTask(down.id).requested).toMatchObject([{ projectId: 'p1', featureId: up.id, targetTitle: 'Up', title: 'Add option', state: 'pending' }])
    const card = await askOf(up.id, 'task_request')
    expect(card).toMatchObject({ kind: 'task_request', from: { featureId: down.id, taskId: 't1', title: 'Down' }, task: proposed, why: 'Down needs the option.' })
    expect((card as { placement?: unknown }).placement).toEqual({ position: 2 })
    const assessor = await assessorOf(up.id)
    expect(createdFor(up.id, 'assessor')[0].prompt).toContain('Down needs the option.')
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', reasoning: 'Fits.', requests: [{ messageId: (card as { messageId: number }).messageId, size: 'small', note: 'In scope.' }],
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    expect(view(up.id).asks).toMatchObject([{ id: card.id, kind: 'task_request', size: 'small', sizeNote: 'In scope.' }])
    await runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'accept' })
    const v = view(up.id)
    expect(v.asks).toEqual([])
    const added = v.tasks.find((t) => t.title === 'Add option')!
    expect(added).toMatchObject({ status: 'waiting', order: 2, requestedBy: { featureId: down.id, taskId: 't1', title: 'Down' }, areas: ['src/option.ts'] })
    const ref = `${up.id}/${added.id}`
    await afterSettle(() => downTask(down.id).dependsOn.includes(ref), 'Down depends on the new task')
    expect(downTask(down.id).requested).toBeUndefined()
    expect(downTask(down.id).status).toBe('blocked')
    // Up runs task a, then the new task; once that is approved, Down links it and picks up in a new implementer.
    await finishTask(up.id, upImpl!, 'a.txt')
    await afterSettle(() => view(up.id).live?.taskId === added.id && view(up.id).live?.sessionId, 'the new task running')
    await finishTask(up.id, view(up.id).live!.sessionId!, 'option.txt')
    await afterSettle(() => {
      const s = view(down.id).live?.sessionId
      return s !== undefined && s !== downImpl && s
    }, 'a new implementer on Down')
    expect(downTask(down.id).links).toMatchObject([{ ref, mode: 'snapshot' }])
    expect(createdFor(down.id, 'implementer')).toHaveLength(2)
    const made = createdFor(down.id, 'implementer')[1]
    expect(made.prompt).toContain('## Picking up')
    expect(made.prompt).toContain('Half done; waits on the option.')
  })

  it('a fixer that requests a task parks, and resumes as a fixer with its review once the task is approved', async () => {
    gates('ask')
    settings.workflow.gates.taskReview = 'agent'
    settings.workflow.projects = { p1: { gates: { taskReview: 'off' } } }
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    await finishTask(down.id, await liveOf(down.id), 'c.txt')
    const reviewer = await liveOf(down.id, 'reviewer')
    const issues = [{ file: 'c.txt', problem: 'c is wrong', severity: 'important' }]
    expect(await tool(reviewer, 'report_review', { result: 'issues', issues })).toMatchObject({ ok: true })
    const fixer = await liveOf(down.id, 'fixer')
    expect(await tool(fixer, 'request_task', { featureId: up.id, task: proposed, why: 'The fix needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    expect(await tool(fixer, 'finish_task', { summary: 'Half fixed; waits on the option.' })).toEqual({ ok: true, text: PARKED_REPLY })
    expect(downTask(down.id)).toMatchObject({ status: 'blocked', parked: 'fixer' })
    const card = await askOf(up.id, 'task_request')
    await runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'accept' })
    await runner.act(up.id, { type: 'start' })
    await finishTask(up.id, await liveOf(up.id), 'a.txt')
    await afterSettle(() => view(up.id).live?.taskId === 't2' && view(up.id).live?.sessionId, 'the new task running')
    await finishTask(up.id, view(up.id).live!.sessionId!, 'option.txt')
    const resumed = await afterSettle(() => {
      const s = view(down.id).live?.kind === 'fixer' && view(down.id).live?.sessionId
      return s !== fixer && s
    }, 'a new fixer on Down')
    expect(resumed).toBeTruthy()
    expect(downTask(down.id)).toMatchObject({ status: 'fixing', links: [{ ref: `${up.id}/t2` }] })
    expect(downTask(down.id).parked).toBeUndefined()
    expect(createdFor(down.id, 'implementer')).toHaveLength(1)
    const made = createdFor(down.id, 'fixer')[1]
    expect(made.prompt).toContain('## Review issues to fix')
    expect(made.prompt).toContain('c is wrong')
  })

  it('with taskRequests auto, a small request is added without a card', async () => {
    gates('auto')
    const { up, down, downImpl } = await requested()
    await park(down.id, downImpl)
    const card = await askOf(up.id, 'task_request')
    const assessor = await assessorOf(up.id)
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', reasoning: 'Fits.', requests: [{ messageId: (card as { messageId: number }).messageId, size: 'small', note: 'In scope.' }],
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    const v = view(up.id)
    expect(v.asks).toEqual([])
    const added = v.tasks.find((t) => t.title === 'Add option')!
    expect(added.requestedBy).toMatchObject({ featureId: down.id })
    await afterSettle(() => downTask(down.id).dependsOn.includes(`${up.id}/${added.id}`), 'Down depends on the new task')
  })

  it('an assessment must size every task request in its batch', async () => {
    gates('ask')
    const { up } = await requested()
    const card = await askOf(up.id, 'task_request')
    const messageId = (card as { messageId: number }).messageId
    const assessor = await assessorOf(up.id)
    expect(await tool(assessor, 'report_assessment', { result: 'absorbed', reasoning: 'Fits.' }))
      .toEqual({ ok: false, error: `Size every task request: message ${messageId}.` })
    expect(view(up.id).assessor).toMatchObject({ status: 'running', sessionId: assessor })
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', reasoning: 'Fits.', requests: [{ messageId, size: 'small', note: 'In scope.' }],
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
  })

  it('with taskRequests auto, a request that changes the plan keeps its card', async () => {
    gates('auto')
    const { up, down, downImpl } = await requested()
    await park(down.id, downImpl)
    const card = await askOf(up.id, 'task_request')
    const assessor = await assessorOf(up.id)
    expect(await tool(assessor, 'report_assessment', {
      result: 'absorbed', reasoning: 'Big.', requests: [{ messageId: (card as { messageId: number }).messageId, size: 'changes_plan', note: 'Reworks a.' }],
    })).toEqual({ ok: true, text: ASSESSED_REPLY })
    expect(view(up.id).asks).toMatchObject([{ id: card.id, size: 'changes_plan' }])
    expect(view(up.id).tasks).toHaveLength(1)
  })

  it('a declined request sends the requester to needs you with the note', async () => {
    gates('ask')
    const { up, down, downImpl } = await requested()
    await park(down.id, downImpl)
    const card = await askOf(up.id, 'task_request')
    await expect(runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'decline' })).rejects.toThrow('Say why, so the other feature knows.')
    await expect(runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'decline', note: '  ' })).rejects.toThrow('Say why, so the other feature knows.')
    await runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'decline', note: 'Out of scope for Up.' })
    expect(view(up.id).asks).toEqual([])
    expect(view(up.id).tasks).toHaveLength(1)
    const t = await afterSettle(() => downTask(down.id).status === 'needs_you' && downTask(down.id), 'Down needs you')
    expect(t.needsYou).toMatchObject({ reason: 'request_declined', declined: { featureId: up.id, targetTitle: 'Up', title: 'Add option', note: 'Out of scope for Up.' } })
    expect(t.needsYou!.detail).toContain('Out of scope for Up.')
  })

  it('a request to a done feature reopens it on Accept (Review Focus 5)', async () => {
    gates('ask')
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    await runner.act(up.id, { type: 'start' })
    const upImpl = await liveOf(up.id)
    await finishTask(up.id, upImpl, 'a.txt')
    await afterSettle(() => view(up.id).phase === 'done' && view(up.id).push?.pushed !== undefined, 'Up done and pushed')
    const clone = view(up.id).clone!
    const pushedBefore = view(up.id).push!.pushed!
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    expect(await tool(downImpl, 'request_task', { featureId: up.id, task: proposed, why: 'Down needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    await park(down.id, downImpl)
    const card = await askOf(up.id, 'task_request')
    await runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'accept' })
    expect(view(up.id).phase).toBe('running')
    const impl = await liveOf(up.id)
    expect(impl).not.toBe(upImpl)
    const made = createdFor(up.id, 'implementer').at(-1)!
    expect(made.cwd).toBe(clone.sessionCwd)
    const added = view(up.id).tasks.find((t) => t.title === 'Add option')!
    expect(added.startCommit).toBe(pushedBefore)
    const end = await finishTask(up.id, impl, 'option.txt')
    await afterSettle(() => view(up.id).phase === 'done' && view(up.id).push?.pushed === end, 'Up pushed again')
    expect(view(up.id).push!.target).toBe(end)
    expect(await refIn(repo, clone.branch)).toBe(end)
    await liveOf(down.id).then((s) => expect(s).not.toBe(downImpl))
  })

  it('a request that would deadlock is placed earlier, and the card answer says so', async () => {
    gates('ask')
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    const up = await plannedFeature('p1', 'Up', [planned('a'), { ...planned('b'), dependsOn: [`${down.id}/t1`] }])
    expect(await tool(downImpl, 'request_task', { featureId: up.id, task: proposed, why: 'Down needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    const card = await askOf(up.id, 'task_request')
    const placement = (card as { placement?: { position: number; reason?: string } }).placement
    expect(placement?.position).toBe(2)
    expect(placement?.reason).toContain('Goes before task')
    await runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'accept' })
    const tasks = [...view(up.id).tasks].sort((x, y) => x.order - y.order)
    expect(tasks.map((t) => t.title)).toEqual(['Task a', 'Add option', 'Task b'])
    await afterSettle(() => downTask(down.id).dependsOn.includes(`${up.id}/${tasks[1].id}`), 'Down depends on the new task')
  })

  it('deleting the target of a pending request sends the requester to needs you (Review Focus 1)', async () => {
    gates('ask')
    const { up, down, downImpl } = await requested()
    await park(down.id, downImpl)
    await askOf(up.id, 'task_request')
    await runner.remove(up.id, { removeClone: true })
    const t = await afterSettle(() => downTask(down.id).status === 'needs_you' && downTask(down.id), 'Down needs you')
    expect(t.needsYou).toMatchObject({ reason: 'request_declined' })
    expect(t.needsYou!.detail).toContain('Up was deleted.')
  })

  it('a target deleted while the request is being recorded still sends the requester to needs you', async () => {
    gates('ask')
    // Holds Down's task_requested step (its clone check) open while Up is deleted.
    const held = gate()
    let holdIn: string | undefined
    const reached = gate()
    const ops: GitOps = {
      ...git,
      async isClean(dir) {
        if (holdIn !== undefined && dir === holdIn) {
          holdIn = undefined
          reached.open()
          await held.promise
        }
        return git.isClean(dir)
      },
    }
    runner = await load(ops)
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    holdIn = view(down.id).clone!.sessionCwd
    const call = tool(downImpl, 'request_task', { featureId: up.id, task: proposed, why: 'Down needs the option.' })
    await reached.promise // Down's step is held
    await runner.remove(up.id, { removeClone: true })
    held.open()
    expect(await call).toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    await afterSettle(() => downTask(down.id).requested?.[0].state === 'declined', 'the request declined')
    expect(downTask(down.id).requested![0].note).toBe('Up was deleted.')
    expect(await tool(downImpl, 'finish_task', { summary: 'Waits on the option.' })).toEqual({ ok: true, text: HANDED_TO_PERSON })
    const t = downTask(down.id)
    expect(t.status).toBe('needs_you')
    expect(t.needsYou!.detail).toContain('Up was deleted.')
  })

  it('deleting the requester withdraws its cards', async () => {
    gates('ask')
    const { up, down } = await requested()
    await askOf(up.id, 'task_request')
    await runner.remove(down.id, { removeClone: true })
    await afterSettle(() => (view(up.id).asks ?? []).length === 0, 'the card withdrawn')
  })

  it("deleting the requester takes its request out of the target's inbound and its next session", async () => {
    gates('ask')
    const { up, down } = await requested({ startUp: false })
    await askOf(up.id, 'task_request')
    expect(view(up.id).inbound.map((m) => m.body.kind)).toContain('task_request')
    await runner.remove(down.id, { removeClone: true })
    await afterSettle(() => (view(up.id).asks ?? []).length === 0, 'the card withdrawn')
    expect(view(up.id).inbound.filter((m) => m.body.kind === 'task_request')).toEqual([])
    await runner.act(up.id, { type: 'start' })
    await liveOf(up.id)
    expect(createdFor(up.id, 'implementer')[0].prompt).not.toContain('Down needs the option.')
  })

  it('a request naming a project starts a new feature on Accept', async () => {
    gates('ask')
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    expect(await tool(downImpl, 'request_task', { projectId: 'p1', task: proposed, why: 'Down needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('a new feature in repo') })
    await park(down.id, downImpl)
    const card = view(down.id).asks![0]
    expect(card).toMatchObject({ kind: 'new_feature', projectId: 'p1', projectName: 'repo', taskId: 't1', task: proposed, why: 'Down needs the option.' })
    expect(downTask(down.id).requested![0].featureId).toBeUndefined()
    await runner.act(down.id, { type: 'answer_ask', askId: card.id, answer: 'accept' })
    expect(view(down.id).asks).toEqual([])
    const nf = runner.list().find((f) => f.id !== down.id)!
    expect(nf).toMatchObject({ projectId: 'p1', title: 'Add option', phase: 'requirements' })
    expect(await runner.startText(nf.id)).toBe(
      'Down asked for this work: Down needs the option.\n\nProposed task: Add option\nNow: There is no option.\nWant: An option.\nDone when: The option works.',
    )
    const requestId = downTask(down.id).requested![0].id
    await afterSettle(() => downTask(down.id).requested?.[0].featureId === nf.id, "Down's request names the new feature")
    expect(view(nf.id).fromRequest).toEqual({ requestId, featureId: down.id, taskId: 't1', title: 'Down' })
    // The new feature's start text is its whole purpose: it gets no request message and no card.
    await settle()
    expect(view(nf.id).asks ?? []).toEqual([])
    expect(view(nf.id).inbound).toEqual([])
    // Once its planner saves a plan, Down waits on the plan's last task.
    expect(await tool(nf.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    await runner.act(nf.id, { type: 'plan_it' })
    const planner = await afterSettle(() => view(nf.id).live?.sessionId, 'the planner of the new feature')
    expect(createdFor(nf.id, 'planning')[0].prompt).not.toContain("Don't plan them yourself")
    expect(await tool(planner, 'save_tasks', { tasks: [planned('x'), planned('y')] })).toMatchObject({ ok: true })
    expect(view(nf.id).fromRequest).toBeUndefined()
    await afterSettle(() => downTask(down.id).dependsOn.includes(`${nf.id}/t2`), 'Down depends on the last task of the new feature')
    expect(downTask(down.id).requested).toBeUndefined()
    expect(downTask(down.id).status).toBe('blocked')
  })

  /** Down's implementer asks for a new feature in p1 and parks; Accept starts it. Returns the new feature with its spec saved. */
  async function newFeatureRequested() {
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    await tool(downImpl, 'request_task', { projectId: 'p1', task: proposed, why: 'Down needs the option.' })
    await park(down.id, downImpl)
    await runner.act(down.id, { type: 'answer_ask', askId: view(down.id).asks![0].id, answer: 'accept' })
    const nf = runner.list().find((f) => f.id !== down.id)!
    await afterSettle(() => downTask(down.id).requested?.[0].featureId === nf.id, "Down's request names the new feature")
    expect(await tool(nf.requirementsSessionId!, 'save_spec', { markdown: '# Spec' })).toMatchObject({ ok: true })
    return { down, nf }
  }

  it("a new feature whose plan depends on the requester's task declines the request instead of making a cycle", async () => {
    gates('ask')
    const { down, nf } = await newFeatureRequested()
    await runner.act(nf.id, { type: 'plan_it' })
    const planner = await afterSettle(() => view(nf.id).live?.sessionId, 'the planner of the new feature')
    expect(await tool(planner, 'save_tasks', { tasks: [{ ...planned('x'), dependsOn: [`${down.id}/t1`] }] })).toMatchObject({ ok: true })
    const t = await afterSettle(() => downTask(down.id).status === 'needs_you' && downTask(down.id), 'Down needs you')
    expect(t.needsYou).toMatchObject({ reason: 'request_declined' })
    expect(t.needsYou!.detail).toContain("Add option depends on this task, so this task can't wait on it.")
    expect(t.dependsOn).toEqual([])
    expect(view(nf.id).fromRequest).toBeUndefined()
  })

  it('a new feature keeps its request when forgetting it fails to save, and answers it after the next plan save', async () => {
    gates('ask')
    const { down, nf } = await newFeatureRequested()
    const save = FeatureStore.prototype.save
    let failed = false
    const spy = vi.spyOn(FeatureStore.prototype, 'save').mockImplementation(function (this: FeatureStore, f, tasks) {
      if (!failed && f.id === nf.id && f.phase === 'plan_review' && f.fromRequest === undefined) {
        failed = true
        return Promise.reject(new Error('disk full'))
      }
      return save.call(this, f, tasks)
    })
    cleanups.push(async () => spy.mockRestore())
    await runner.act(nf.id, { type: 'plan_it' })
    const planner = await afterSettle(() => view(nf.id).live?.sessionId, 'the planner of the new feature')
    const r = await tool(planner, 'save_tasks', { tasks: [planned('x')] })
    expect(r).toMatchObject({ ok: false })
    expect(failed).toBe(true)
    expect(view(nf.id).fromRequest).toMatchObject({ featureId: down.id, taskId: 't1' })
    await settle()
    expect(downTask(down.id).dependsOn).toEqual([])
    expect(downTask(down.id).requested).toMatchObject([{ state: 'pending', featureId: nf.id }])
    await runner.act(nf.id, { type: 'replan' })
    const again = await afterSettle(() => { const s = view(nf.id).live?.sessionId; return s !== planner && s }, 'a new planner')
    expect(await tool(again, 'save_tasks', { tasks: [planned('x')] })).toMatchObject({ ok: true })
    const last = view(nf.id).tasks.at(-1)!.id
    await afterSettle(() => downTask(down.id).dependsOn.includes(`${nf.id}/${last}`), 'Down depends on the new feature')
    expect(view(nf.id).fromRequest).toBeUndefined()
  })

  it('a new feature deleted before its plan is saved declines the request', async () => {
    gates('ask')
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    await tool(downImpl, 'request_task', { projectId: 'p1', task: proposed, why: 'Down needs the option.' })
    await park(down.id, downImpl)
    await runner.act(down.id, { type: 'answer_ask', askId: view(down.id).asks![0].id, answer: 'accept' })
    const nf = runner.list().find((f) => f.id !== down.id)!
    await runner.remove(nf.id, { removeClone: true })
    const t = await afterSettle(() => downTask(down.id).status === 'needs_you' && downTask(down.id), 'Down needs you')
    expect(t.needsYou).toMatchObject({ reason: 'request_declined' })
    expect(t.needsYou!.detail).toContain('Add option was deleted.')
  })

  it('a declined new-feature card sends the requester to needs you', async () => {
    gates('ask')
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    await tool(downImpl, 'request_task', { projectId: 'p1', task: proposed, why: 'Down needs the option.' })
    await park(down.id, downImpl)
    const card = view(down.id).asks![0]
    await runner.act(down.id, { type: 'answer_ask', askId: card.id, answer: 'decline' })
    expect(view(down.id).asks).toEqual([])
    expect(runner.list()).toHaveLength(1)
    expect(downTask(down.id).status).toBe('needs_you')
  })

  it('accept is refused while the target has no saved plan', async () => {
    gates('ask')
    const up = await runner.create('p1', 'Up', 'x')
    const down = await plannedFeature('p2', 'Down', [planned('c')])
    await runner.act(down.id, { type: 'start' })
    const downImpl = await liveOf(down.id)
    expect(await tool(downImpl, 'request_task', { featureId: up.id, task: proposed, why: 'Down needs the option.' }))
      .toEqual({ ok: true, text: REQUESTED_REPLY('Up') })
    const card = await askOf(up.id, 'task_request')
    await expect(runner.act(up.id, { type: 'answer_ask', askId: card.id, answer: 'accept' }))
      .rejects.toThrow('Up has no saved plan yet. Accept once its plan is saved.')
    expect(view(up.id).asks).toEqual([card])
  })

  it('an implementer is told the features it can ask, by id: its upstreams and the live features in its repo', async () => {
    gates('ask')
    const up = await plannedFeature('p1', 'Up', [planned('a')])
    const side = await plannedFeature('p2', 'Side', [planned('s')])
    const far = await plannedFeature('p1', 'Far', [planned('f')])
    const down = await plannedFeature('p2', 'Down', [planned('c'), { ...planned('d'), dependsOn: [`${up.id}/t1`] }])
    await runner.act(down.id, { type: 'start' })
    await liveOf(down.id)
    const prompt = createdFor(down.id, 'implementer')[0].prompt!
    expect(prompt).toContain(
      `## Features you can ask\n\n- Up (repo): ${up.id}\n- Side (repo2): ${side.id}\n\nUse these ids as featureId in mcp__sennit__request_task.`,
    )
    expect(prompt).not.toContain(far.id)
  })

  it('request_task refuses the wrong callers and targets', async () => {
    gates('ask')
    const { up, down, downImpl } = await requested()
    const call = (sessionId: string, args: object) => tool(sessionId, 'request_task', { task: proposed, why: 'w', ...args })
    expect(await call(downImpl, { featureId: up.id, forTaskId: 't1' })).toEqual({ ok: false, error: 'forTaskId is only for assessors.' })
    expect(await call(downImpl, { featureId: down.id })).toEqual({ ok: false, error: 'Your own feature: add the work to your own task instead.' })
    expect(await call(downImpl, { featureId: 'nope' })).toEqual({
      ok: false,
      error: `Sennit has no feature with that id (live features: Up: ${up.id}). If no feature covers this work, call again with projectId (repo: p1, repo2: p2).`,
    })
    // Up's assessor (it is sizing Down's request) must name the waiting task.
    const assessor = await assessorOf(up.id)
    expect(await call(assessor, { featureId: down.id })).toEqual({ ok: false, error: 'Name the waiting task that needs it in forTaskId.' })
    await park(down.id, downImpl)
    expect(await call(downImpl, { featureId: up.id })).toEqual({ ok: false, error: NOT_LIVE })
  })
})
