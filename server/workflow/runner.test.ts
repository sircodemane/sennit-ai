import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NewSessionRequest, ProjectInfo, SendMode, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
import { featureAttention, type FeatureView } from '../../shared/workflow.ts'
import { featureDir } from '../paths.ts'
import type { Db } from '../db/db.ts'
import { openTestDb } from '../../test/db.ts'
import { defaultSettings } from '../store/settings.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { git, type GitOps } from './git.ts'
import { FINISHED_REPLY, RESUME_TEXT } from './machine.ts'
import { FeatureStore } from './store.ts'
import { WorkflowRunner, type WorkflowSessions } from './runner.ts'

const run = promisify(execFile)
const commitArgs = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q']

class FakeSessions implements WorkflowSessions {
  created: NewSessionRequest[] = []
  sent: [string, string][] = []
  interrupted: string[] = []
  removed: string[] = []
  failCreates = 0
  /** While set, create waits for it (holds a start_session effect open). */
  hold: Promise<void> | undefined
  private n = 0
  private all = new Map<string, SessionSummary>()

  async create(req: NewSessionRequest): Promise<SessionSummary> {
    this.created.push(req)
    if (this.hold) await this.hold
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
  send(id: string, text: string, _mode: SendMode): string {
    if (!this.all.has(id)) throw new Error(`Unknown session: ${id}`)
    this.sent.push([id, text])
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
let home: string
let db: Db
let project: ProjectInfo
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
    projects: { get: (id: string) => (id === project.id ? project : undefined) },
    settings: () => settings,
    sessions: fake,
    broadcast: (e: ServerEvent) => { events.push(e) },
    git: gitOps,
  }
}
async function load(gitOps?: GitOps): Promise<WorkflowRunner> {
  const r = await WorkflowRunner.load(depsWith(gitOps))
  runners.push(r)
  return r
}

beforeEach(async () => {
  repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-runner-repo-')))
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-runner-home-')))
  await run('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  await run('git', ['config', 'core.autocrlf', 'false'], { cwd: repo })
  await fs.writeFile(path.join(repo, 'readme.txt'), 'hi\n')
  await fs.writeFile(path.join(repo, '.gitignore'), '*.env\n')
  await run('git', ['add', '.'], { cwd: repo })
  await run('git', [...commitArgs, '-m', 'init'], { cwd: repo })
  project = { id: 'p1', name: 'repo', path: repo, gitRoot: repo, branch: 'main' }
  settings = defaultSettings()
  db = openTestDb()
  fake = new FakeSessions()
  events = []
  runner = await load()
})

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
  for (const r of runners.splice(0)) await r.shutdown()
  db.close()
  await fs.rm(home, { recursive: true, force: true })
  await fs.rm(repo, { recursive: true, force: true })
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
async function waitFor<T>(get: () => T | undefined | false | null | Promise<T | undefined | false | null>, what = 'condition', ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await get()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
const view = (id: string, r: WorkflowRunner = runner): FeatureView => r.get(id)!
const waitLive = (id: string, sessionId: string, r: WorkflowRunner = runner) =>
  waitFor(() => view(id, r).live?.sessionId === sessionId, `live session ${sessionId}`)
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
/** A GitOps whose createClone waits for the returned gate once `started` is set. */
function heldClone() {
  const g = gate()
  let started = false
  let creates = 0
  const ops: GitOps = {
    ...git,
    async createClone(o) {
      creates += 1
      started = true
      await g.promise
      return git.createClone(o)
    },
  }
  return { ops, open: g.open, started: () => started, creates: () => creates }
}
/** A GitOps whose pushBack calls each wait for their own gate, logging when each starts and ends. */
function heldPush() {
  const opens: (() => void)[] = []
  const log: string[] = []
  const ops: GitOps = {
    ...git,
    async pushBack(o) {
      log.push(`start ${o.commit}`)
      const g = gate()
      opens.push(g.open)
      await g.promise
      try {
        await git.pushBack(o)
      } finally {
        log.push(`end ${o.commit}`)
      }
    },
  }
  return { ops, log, calls: () => opens.length, open: (i: number) => opens[i]() }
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
  await waitLive(f.id, 's2')
  expect(await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
  return f
}
/** Runs to task 1's implementer (s3) live. */
async function toImplementer() {
  const f = await toPlanReview()
  await runner.act(f.id, { type: 'start' })
  await waitLive(f.id, 's3')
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

describe('WorkflowRunner', { timeout: 30_000 }, () => {
  it('runs a feature from requirements to done', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto' }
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
    await waitLive(f.id, 's2')
    expect(fake.created[1]).toMatchObject({ cwd: project.path, title: 'CSV export · planning', workflow: { role: 'planning', kind: 'planning' }, prompt: expect.stringContaining('# Spec') })
    expect(await tool('s2', 'save_tasks', { tasks: [planned('a'), planned('b')] })).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
    expect(featureAttention(view(f.id))).toEqual({ kind: 'plan_review' })

    await runner.act(f.id, { type: 'start' })
    const clone = await waitFor(() => view(f.id).clone, 'clone')
    expect(clone.branch).toBe('sennit/csv-export')
    expect(clone.path).toBe(path.join(home, 'clones', project.id, 'csv-export'))
    expect(await currentBranch(clone.path)).toBe('sennit/csv-export')
    await waitLive(f.id, 's3')
    expect(fake.created[2]).toMatchObject({ cwd: clone.sessionCwd, title: 'CSV export · task 1 · implementer', workflow: { taskId: 't1', role: 'implementer', kind: 'implementer' } })
    expect(path.relative(clone.path, fake.created[2].cwd).startsWith('..')).toBe(false)
    // The first task starts from the new clone's HEAD.
    expect(view(f.id).tasks[0]).toMatchObject({ startCommit: clone.baseCommit, sessions: [{ sessionId: 's3', startHead: clone.baseCommit }] })
    await commitIn(clone.sessionCwd, 'a.txt')
    expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's4')
    expect(fake.created[3]).toMatchObject({ title: 'CSV export · task 1 · reviewer', workflow: { role: 'reviewer', kind: 'reviewer' }, prompt: expect.stringContaining('a.txt') })
    expect(await tool('s4', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    expect(view(f.id).tasks[0].status).toBe('your_review')
    expect(featureAttention(view(f.id))).toEqual({ kind: 'task_review', taskId: 't1' })
    expect((await runner.diff(f.id, 't1')).map((d) => d.path)).toEqual(['a.txt'])
    expect(await runner.diff(f.id, 't2')).toEqual([])
    await waitFor(async () => (await runner.reviews(f.id, 't1')).length === 1, 'review written')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })

    await waitLive(f.id, 's5')
    expect(fake.created[4].prompt).toContain('Task a: did a') // earlier tasks
    await commitIn(clone.sessionCwd, 'b.txt')
    expect(await tool('s5', 'finish_task', { summary: 'did b' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    await runner.act(f.id, { type: 'approve', taskId: 't2' })
    expect(view(f.id).phase).toBe('done')
    expect((await runner.diff(f.id, 't2')).map((d) => d.path)).toEqual(['b.txt'])
    // The finished work is in the person's checkout on Sennit's branch; their own branch is untouched.
    const tip = (await run('git', ['rev-parse', 'HEAD'], { cwd: clone.path })).stdout.trim()
    await waitFor(async () => (await refIn(repo, 'sennit/csv-export')) === tip, 'the final push')
    await waitFor(() => view(f.id).push?.pushed === tip, 'the push recorded')
    expect(await currentBranch(project.path)).toBe('main')
    expect(await exists(path.join(repo, 'a.txt'))).toBe(false)
    expect(events.some((e) => e.type === 'feature.updated' && e.feature.phase === 'done')).toBe(true)

    // A fresh runner sees the same state on disk.
    const again = await load()
    expect(view(f.id, again)).toMatchObject({ phase: 'done', tasks: [{ status: 'approved' }, { status: 'approved' }] })
  })

  it('reads turn.done during the finish_task check as part of the same step (Review Focus 4)', async () => {
    let slow = false
    const slowGit: GitOps = {
      ...git,
      async isClean(dir) {
        if (slow) await new Promise((r) => setTimeout(r, 200))
        return git.isClean(dir)
      },
    }
    await runner.shutdown()
    runner = await load(slowGit)
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    slow = true
    const reply = tool('s3', 'finish_task', { summary: 'did a' })
    runner.observe(turnDone('s3'))
    expect(await reply).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's4')
    expect(view(f.id).tasks[0].status).toBe('agent_review')
    const statuses = events.flatMap((e) => (e.type === 'feature.updated' ? e.feature.tasks.map((t) => t.status) : []))
    expect(statuses).not.toContain('needs_you')
  })

  it('an agent review with important issues starts a fixer with that review, two rounds, then your review', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's4')
    const issue = (problem: string) => ({ file: 'a.txt', problem, severity: 'important' })
    expect(await tool('s4', 'report_review', { result: 'issues', issues: [issue('round one bug')] })).toMatchObject({ ok: true })
    await waitLive(f.id, 's5')
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'fixing', round: 1 })
    expect(fake.created[4]).toMatchObject({ workflow: { kind: 'fixer' }, prompt: expect.stringContaining('round one bug') })
    await commitIn(clone.sessionCwd, 'fix1.txt')
    expect(await tool('s5', 'finish_task', { summary: 'fixed one' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'issues', issues: [issue('round two bug')] })).toMatchObject({ ok: true })
    await waitLive(f.id, 's7')
    // The second fixer answers the second review, never the first one again.
    expect(fake.created[6].prompt).toContain('round two bug')
    expect(fake.created[6].prompt).not.toContain('round one bug')
    await commitIn(clone.sessionCwd, 'fix2.txt')
    expect(await tool('s7', 'finish_task', { summary: 'fixed two' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's8')
    expect(await tool('s8', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'your_review', round: 3 })
    expect(view(f.id).tasks[0].needsYou).toBeUndefined()
    await waitFor(async () => (await runner.reviews(f.id, 't1')).length === 3, 'three reviews written')
  })

  it('a retried fixer answers the latest review', async () => {
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    await tool('s3', 'finish_task', { summary: 'did a' })
    await waitLive(f.id, 's4')
    await tool('s4', 'report_review', { result: 'issues', issues: [{ file: 'a.txt', problem: 'the bug', severity: 'important' }] })
    await waitLive(f.id, 's5')
    runner.observe({ type: 'session.updated', session: { ...fake.get('s5')!, state: 'error', error: 'Claude exited' } })
    await waitFor(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    await runner.act(f.id, { type: 'retry', taskId: 't1' })
    await waitLive(f.id, 's6')
    expect(fake.created[5]).toMatchObject({ workflow: { kind: 'fixer' }, prompt: expect.stringContaining('the bug') })
  })

  it('treats turn.done without the tool call as stopped without finishing', async () => {
    const { f } = await toImplementer()
    runner.observe(turnDone('s3'))
    await waitFor(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'stopped_without_finishing', retry: 'implementer' })
    await runner.act(f.id, { type: 'nudge' })
    await waitFor(() => fake.sent.some(([id, t]) => id === 's3' && t.includes('finish_task')), 'nudge sent')
  })

  it('a quick pause and resume does not read the interrupted turn as a stop', async () => {
    const { f } = await toImplementer()
    await runner.act(f.id, { type: 'pause' })
    await waitFor(() => fake.interrupted.includes('s3'), 's3 interrupted')
    await runner.act(f.id, { type: 'resume' })
    await waitFor(() => fake.sent.some(([id, t]) => id === 's3' && t === RESUME_TEXT), 'resume sent')
    // The interrupted turn ends only now, after the resume.
    runner.observe(stoppedTurnDone('s3'))
    await expect(runner.act(f.id, { type: 'nudge' })).rejects.toThrow('Nothing to nudge.')
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'implementing' })
    // A later stop the person makes in the chat still counts.
    runner.observe(stoppedTurnDone('s3'))
    await waitFor(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'stopped_without_finishing' })
  })

  it('a workflow interrupt asks to stop background tasks too', async () => {
    const { f } = await toImplementer()
    await runner.act(f.id, { type: 'pause' })
    await waitFor(() => fake.interrupted.includes('s3'), 's3 interrupted')
    expect(fake.interruptOpts[fake.interrupted.indexOf('s3')]).toEqual({ stopTasks: true })
  })

  it('rejects bad tasks back to the planner with every error', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    await runner.act(f.id, { type: 'plan_it' })
    await waitLive(f.id, 's2')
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
    await waitFor(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'session_failed', detail: 'Claude could not start', retry: 'implementer' })
    const creates = fake.created.length
    await runner.act(f.id, { type: 'retry', taskId: 't1' })
    await waitLive(f.id, 's3')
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
    await waitLive(f.id, 's3')
    await waitFor(() => fake.interrupted.includes('s2'), 'stale planner interrupted')
    expect(view(f.id).planningSessionIds).toEqual(['s3'])
    expect(await tool('s2', 'save_tasks', { tasks: [planned('a')] })).toMatchObject({ ok: false })
  })

  it('a session that errors needs you', async () => {
    const { f } = await toImplementer()
    runner.observe({ type: 'session.updated', session: { ...fake.get('s3')!, state: 'error', error: 'Claude exited' } })
    await waitFor(() => view(f.id).tasks[0].status === 'needs_you', 'needs you')
    expect(view(f.id).tasks[0].needsYou).toMatchObject({ reason: 'session_failed', detail: 'Claude exited' })
  })

  it('an existing branch stops preparing with needs you (Review Focus 3)', async () => {
    const f = await toPlanReview()
    // Made after create picked the slug (create skips a slug whose branch exists).
    await run('git', ['branch', 'sennit/csv-export'], { cwd: repo })
    await runner.act(f.id, { type: 'start' })
    const blocked = await waitFor(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
    expect(blocked.detail).toContain('sennit/csv-export')
    expect(view(f.id).clone).toBeUndefined()
    expect(view(f.id).phase).toBe('preparing')
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
    expect(featureAttention(view(f.id))).toEqual({ kind: 'needs_you', reason: 'setup_failed' })
  })

  it('comes back paused after a restart and resumes the same session (Review Focus 2)', async () => {
    const { f } = await toImplementer()
    await runner.shutdown()
    const again = await load()
    expect(view(f.id, again).paused).toEqual({ resume: { kind: 'message', sessionId: 's3' } })
    await again.act(f.id, { type: 'resume' })
    await waitFor(() => fake.sent.some(([id, t]) => id === 's3' && t === RESUME_TEXT), 'resume sent')
    expect(view(f.id, again).paused).toBeUndefined()
  })

  it('a restart during setup needs you, and retry reuses the recorded clone (Review Focus 2)', async () => {
    let creates = 0
    const counting: GitOps = { ...git, createClone: (o) => { creates += 1; return git.createClone(o) } }
    await runner.shutdown()
    runner = await load(counting)
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const clone = await waitFor(() => view(f.id).clone, 'clone')
    expect(view(f.id).setup?.status).toBe('running')
    await runner.shutdown()

    const again = await load(counting)
    expect(view(f.id, again)).toMatchObject({ phase: 'preparing', setup: { status: 'failed' }, blocked: { reason: 'setup_failed', retry: 'prepare' } })
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "0"' }
    await again.act(f.id, { type: 'retry' })
    await waitLive(f.id, 's3', again)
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
    const blocked = await waitFor(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
    expect(blocked.detail).toContain('disk full')
    expect(blocked.detail).not.toContain('could not remove')
    expect(view(f.id).clone).toBeUndefined()
    expect(await exists(path.join(home, 'clones', project.id, 'csv-export'))).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv-export'], { cwd: repo })).stdout.trim()).toBe('')

    failCopy = false
    await runner.act(f.id, { type: 'retry' })
    await waitLive(f.id, 's3')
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
    const blocked = await waitFor(() => view(f.id).blocked, 'blocked')
    expect(blocked.detail).toBe('Sennit could not copy the .worktreeinclude files: disk full (Sennit could not remove the new clone: folder locked)')
    await git.removeClone(path.join(home, 'clones', project.id, 'csv-export'))
  })

  it('runs the setup command and copies included files', async () => {
    await fs.writeFile(path.join(repo, 'x.env'), 'SECRET=1\n')
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'x.env\n')
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\',\'1\')"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await waitLive(f.id, 's3')
    const clone = view(f.id).clone!
    expect(view(f.id).setup).toMatchObject({ status: 'ok', command: settings.workflow.projects[project.id].setupCommand })
    expect(await fs.readFile(path.join(clone.sessionCwd, 'setup.txt'), 'utf8')).toBe('1')
    expect(await fs.readFile(path.join(clone.path, 'x.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it('a failed setup needs you; continue anyway starts the first task', async () => {
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "console.log(\'boom\'); process.exit(3)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await waitFor(() => view(f.id).blocked, 'blocked')
    expect(blocked).toMatchObject({ reason: 'setup_failed', retry: 'setup' })
    expect(blocked.detail).toContain('boom')
    await runner.act(f.id, { type: 'continue_anyway' })
    await waitLive(f.id, 's3')
  })

  it('set_tasks edits waiting tasks and marks them edited', async () => {
    const f = await runner.create(project.id, 'CSV export')
    await tool('s1', 'save_spec', { markdown: '# Spec' })
    await runner.act(f.id, { type: 'plan_it' })
    await expect(runner.act(f.id, { type: 'set_tasks', tasks: [] })).rejects.toThrow('Wait for the planner to finish.')
    await waitLive(f.id, 's2')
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
    const r2 = await WorkflowRunner.load({ ...depsWith(), projects: { get: () => plain } })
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
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    await finishTask(f.id, 's3', 'a.txt')
    await waitLive(f.id, 's4')
    await waitFor(() => branchListed('sennit/csv-export'), 'the push')
    await runner.remove(f.id, { removeClone: true })
    expect(await branchListed('sennit/csv-export')).toBe(true)
    const again = await runner.create(project.id, 'CSV export')
    expect(again.slug).toBe('csv-export-2')
    await tool('s5', 'save_spec', { markdown: '# Spec' })
    await runner.act(again.id, { type: 'plan_it' })
    await waitLive(again.id, 's6')
    await tool('s6', 'save_tasks', { tasks: [planned('a')] })
    await runner.act(again.id, { type: 'start' })
    const live = await waitFor(() => view(again.id).live?.sessionId, 'implementer live')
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
    expect(launch.allowedTools).toEqual(['mcp__sennit__save_spec'])
    expect(launch.briefFile).toMatch(/requirements\.md$/)
    expect(launch.tools.tools().map((t) => t.name)).toEqual(['save_spec'])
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
    await waitFor(() => held.started(), 'createClone called')
    const down = runner.shutdown()
    held.open()
    await down

    const again = await load(held.ops)
    const clone = view(f.id, again).clone
    expect(clone?.branch).toBe('sennit/csv-export')
    expect(view(f.id, again)).toMatchObject({ phase: 'running', paused: { resume: { kind: 'start', session: 'implementer', taskId: 't1' } } })
    expect(fake.created).toHaveLength(2) // no implementer started while closing
    await again.act(f.id, { type: 'resume' })
    await waitLive(f.id, 's3', again)
    expect(fake.created[2].cwd).toBe(clone!.sessionCwd)
    expect(held.creates()).toBe(1)
  })

  it('remove during prepare waits for it and removes the clone it made', async () => {
    const held = heldClone()
    await runner.shutdown()
    runner = await load(held.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await waitFor(() => held.started(), 'createClone called')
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
    await waitFor(() => fake.created.length === 2, 'planner create called')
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
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const clone = await waitFor(() => view(f.id).clone, 'clone')
    expect(view(f.id).setup?.status).toBe('running')
    await runner.remove(f.id, { removeClone: true })
    expect(await exists(clone.path)).toBe(false)
    expect(runner.get(f.id)).toBeUndefined()
  })

  it('waits for a pending review write before deleting the feature folder', async () => {
    const { f, clone } = await toImplementer()
    await commitIn(clone.sessionCwd, 'a.txt')
    await tool('s3', 'finish_task', { summary: 'did a' })
    await waitLive(f.id, 's4')
    const g = gate()
    const realWrite = FeatureStore.prototype.writeReview
    let started = false
    const spy = vi.spyOn(FeatureStore.prototype, 'writeReview').mockImplementation(async function (this: FeatureStore, ...args) {
      started = true
      await g.promise
      return realWrite.apply(this, args)
    })
    try {
      await tool('s4', 'report_review', { result: 'clean', issues: [] })
      await waitFor(() => started, 'review write started')
      let done = false
      const removing = runner.remove(f.id, { removeClone: false }).then(() => { done = true })
      await new Promise((r) => setTimeout(r, 50))
      expect(done).toBe(false)
      g.open()
      await removing
    } finally {
      g.open()
      spy.mockRestore()
    }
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
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(() => view(f.id).push?.pushed === end, 'the push recorded')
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
    await waitFor(async () => (await refIn(repo, 'sennit/old')) === target, 'the push on load')
    await waitFor(() => view('stored', again).push?.pushed === target, 'the push recorded')
  })

  it('remove deletes the store folder and the clone, keeps the branch in the project folder', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(async () => (await refIn(repo, 'sennit/csv-export')) === end, 'the push')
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
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    expect(await runner.unpushed(f.id)).toBe(0)
    const end = await finishTask(f.id, 's3', 'a.txt')
    await waitLive(f.id, 's4')
    await waitFor(async () => (await refIn(repo, 'sennit/csv-export')) === end, 'the push')
    await waitFor(() => view(f.id).push?.pushed === end, 'the push recorded')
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
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    expect(view(f.id).tasks[0].endCommit).toBe(end)
    await waitFor(() => held.calls() === 1, 'the push started')
    await waitLive(f.id, 's4')
    await commitIn(clone.sessionCwd, 'b.txt') // the next implementer's work, not yet reviewed
    held.open(0)
    await waitFor(() => view(f.id).push?.pushed === end, 'the push recorded')
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
    expect(await runner.unpushed(f.id)).toBe(1)
  })

  it('a push refused because the branch is checked out keeps the run going; Retry push lands it (Review Focus 1)', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    // The person checks out Sennit's branch in their project folder (made after the clone, so Start didn't refuse).
    await run('git', ['checkout', '-q', '-b', 'sennit/csv-export'], { cwd: repo })
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    const error = await waitFor(() => view(f.id).push?.error, 'the push error')
    expect(error).toContain('checked out')
    expect(view(f.id)).toMatchObject({ phase: 'running', push: { target: end } })
    expect(view(f.id).push?.pushed).toBeUndefined()
    await waitLive(f.id, 's4')
    expect(view(f.id).tasks[1].status).toBe('implementing')
    expect(featureAttention(view(f.id))).toEqual({ kind: 'push' })

    await run('git', ['checkout', '-q', 'main'], { cwd: repo })
    await runner.act(f.id, { type: 'push' })
    await waitFor(() => view(f.id).push?.pushed === end, 'the retried push recorded')
    expect(view(f.id).push).toEqual({ target: end, pushed: end })
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
    expect(featureAttention(view(f.id))).toBeUndefined()
  })

  it('a push waiting under ask goes out when the gate is switched to auto', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'ask', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    const end = await finishTask(f.id, 's3', 'a.txt')
    await runner.act(f.id, { type: 'approve', taskId: 't1' })
    await waitLive(f.id, 's4')
    expect(view(f.id).push).toEqual({ target: end })
    settings.workflow.gates = { ...settings.workflow.gates, pushBack: 'auto', dependencyStart: 'auto' }
    runner.gatesChanged()
    await waitFor(() => view(f.id).push?.pushed === end, 'the push recorded')
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end)
  })

  it('a missing project fails the push in plain words', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'human', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    await finishTask(f.id, 's3', 'a.txt')
    const real = project
    project = { ...project, id: 'gone' }
    try {
      await runner.act(f.id, { type: 'approve', taskId: 't1' })
      expect(await waitFor(() => view(f.id).push?.error, 'the push error')).toBe("Sennit can't find this feature's project.")
      // The approval also started the next implementer, which needs the project too: that task needs you.
      await waitFor(() => view(f.id).tasks.find((t) => t.id === 't2')?.status === 'needs_you', 'the next task needs you')
    } finally {
      project = real
    }
  })

  it('runs one push at a time per feature, in order, each pushing the target when it runs', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(() => held.calls() === 1, 'the first push started')
    await waitLive(f.id, 's4')
    await finishTask(f.id, 's4', 'b.txt') // the last task: done, and the target moves to HEAD
    await waitFor(() => view(f.id).phase === 'done', 'done')
    const tip = view(f.id).push!.target!
    await new Promise((r) => setTimeout(r, 50))
    expect(held.calls()).toBe(1) // the second push waits for the first
    held.open(0)
    await waitFor(() => held.calls() === 2, 'the second push started')
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`, `start ${tip}`])
    held.open(1)
    await waitFor(() => view(f.id).push?.pushed === tip, 'the last push recorded')
    expect(await refIn(repo, 'sennit/csv-export')).toBe(tip)
    expect(held.calls()).toBe(2)
  })

  it('a settings save that leaves pushBack as it was starts no extra push', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(() => held.calls() === 1, 'the first push started')
    runner.gatesChanged() // as the route does on every settings save, e.g. when a model default changed
    await new Promise((r) => setTimeout(r, 50))
    held.open(0)
    await waitFor(() => view(f.id).push?.pushed === end1, 'the push recorded')
    await new Promise((r) => setTimeout(r, 50))
    expect(held.calls()).toBe(1)
  })

  it('remove waits for a running push before deleting the clone, and starts no queued one', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f, clone } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(() => held.calls() === 1, 'the first push started')
    await waitLive(f.id, 's4')
    await finishTask(f.id, 's4', 'b.txt') // queues a second push behind the first
    let done = false
    const removing = runner.remove(f.id, { removeClone: true }).then((r) => { done = true; return r })
    await new Promise((r) => setTimeout(r, 50))
    expect(done).toBe(false)
    expect(await exists(clone.path)).toBe(true)
    held.open(0)
    expect(await removing).toEqual({})
    expect(held.log).toEqual([`start ${end1}`, `end ${end1}`])
    expect(await refIn(repo, 'sennit/csv-export')).toBe(end1)
    expect(await exists(clone.path)).toBe(false)
  })

  it('shutdown lets a running push finish and records it', async () => {
    const held = heldPush()
    await runner.shutdown()
    runner = await load(held.ops)
    settings.workflow.gates = { planReview: 'ask', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto' }
    const { f } = await toImplementer()
    const end1 = await finishTask(f.id, 's3', 'a.txt')
    await waitFor(() => held.calls() === 1, 'the push started')
    let down = false
    const closing = runner.shutdown().then(() => { down = true })
    await new Promise((r) => setTimeout(r, 50))
    expect(down).toBe(false)
    held.open(0)
    await closing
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
