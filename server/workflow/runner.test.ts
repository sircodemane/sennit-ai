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
      createdAt: '2026-12-08T00:00:00Z', lastActiveAt: '2026-12-08T00:00:00Z', state: 'working', openDecisions: 0, backgroundTasks: 0,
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
  async interrupt(id: string): Promise<void> {
    this.interrupted.push(id)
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
  const { state: _s, openDecisions: _o, backgroundTasks: _b, ...meta } = s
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
/** A GitOps whose createWorktree waits for the returned gate once `started` is set. */
function heldWorktree() {
  const g = gate()
  let started = false
  let creates = 0
  const ops: GitOps = {
    ...git,
    async createWorktree(o) {
      creates += 1
      started = true
      await g.promise
      return git.createWorktree(o)
    },
  }
  return { ops, open: g.open, started: () => started, creates: () => creates }
}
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
  return { f, wt: view(f.id).worktree! }
}

describe('WorkflowRunner', { timeout: 30_000 }, () => {
  it('runs a feature from requirements to done', async () => {
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human' }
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
    const wt = await waitFor(() => view(f.id).worktree, 'worktree')
    expect(wt.branch).toBe('sennit/csv-export')
    await waitLive(f.id, 's3')
    expect(fake.created[2]).toMatchObject({ cwd: wt.sessionCwd, title: 'CSV export · task 1 · implementer', workflow: { taskId: 't1', role: 'implementer', kind: 'implementer' } })
    // The first task starts from the new worktree's HEAD.
    expect(view(f.id).tasks[0]).toMatchObject({ startCommit: wt.baseCommit, sessions: [{ sessionId: 's3', startHead: wt.baseCommit }] })
    await commitIn(wt.sessionCwd, 'a.txt')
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
    await commitIn(wt.sessionCwd, 'b.txt')
    expect(await tool('s5', 'finish_task', { summary: 'did b' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    await runner.act(f.id, { type: 'approve', taskId: 't2' })
    expect(view(f.id).phase).toBe('done')
    expect((await runner.diff(f.id, 't2')).map((d) => d.path)).toEqual(['b.txt'])
    expect(await currentBranch(project.path)).toBe('main')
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
    const { f, wt } = await toImplementer()
    await commitIn(wt.sessionCwd, 'a.txt')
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
    settings.workflow.gates = { planReview: 'ask', taskReview: 'agent_then_human' }
    const { f, wt } = await toImplementer()
    await commitIn(wt.sessionCwd, 'a.txt')
    expect(await tool('s3', 'finish_task', { summary: 'did a' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's4')
    const issue = (problem: string) => ({ file: 'a.txt', problem, severity: 'important' })
    expect(await tool('s4', 'report_review', { result: 'issues', issues: [issue('round one bug')] })).toMatchObject({ ok: true })
    await waitLive(f.id, 's5')
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'fixing', round: 1 })
    expect(fake.created[4]).toMatchObject({ workflow: { kind: 'fixer' }, prompt: expect.stringContaining('round one bug') })
    await commitIn(wt.sessionCwd, 'fix1.txt')
    expect(await tool('s5', 'finish_task', { summary: 'fixed one' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's6')
    expect(await tool('s6', 'report_review', { result: 'issues', issues: [issue('round two bug')] })).toMatchObject({ ok: true })
    await waitLive(f.id, 's7')
    // The second fixer answers the second review, never the first one again.
    expect(fake.created[6].prompt).toContain('round two bug')
    expect(fake.created[6].prompt).not.toContain('round one bug')
    await commitIn(wt.sessionCwd, 'fix2.txt')
    expect(await tool('s7', 'finish_task', { summary: 'fixed two' })).toEqual({ ok: true, text: FINISHED_REPLY })
    await waitLive(f.id, 's8')
    expect(await tool('s8', 'report_review', { result: 'clean', issues: [] })).toMatchObject({ ok: true })
    expect(view(f.id).tasks[0]).toMatchObject({ status: 'your_review', round: 3 })
    expect(view(f.id).tasks[0].needsYou).toBeUndefined()
    await waitFor(async () => (await runner.reviews(f.id, 't1')).length === 3, 'three reviews written')
  })

  it('a retried fixer answers the latest review', async () => {
    const { f, wt } = await toImplementer()
    await commitIn(wt.sessionCwd, 'a.txt')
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
    expect(view(f.id).worktree).toBeUndefined()
    expect(view(f.id).phase).toBe('preparing')
    expect(await exists(path.join(home, 'worktrees', project.id, 'csv-export'))).toBe(false)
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

  it('a restart during setup needs you, and retry reuses the recorded worktree (Review Focus 2)', async () => {
    let creates = 0
    const counting: GitOps = { ...git, createWorktree: (o) => { creates += 1; return git.createWorktree(o) } }
    await runner.shutdown()
    runner = await load(counting)
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const wt = await waitFor(() => view(f.id).worktree, 'worktree')
    expect(view(f.id).setup?.status).toBe('running')
    await runner.shutdown()

    const again = await load(counting)
    expect(view(f.id, again)).toMatchObject({ phase: 'preparing', setup: { status: 'failed' }, blocked: { reason: 'setup_failed', retry: 'prepare' } })
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "0"' }
    await again.act(f.id, { type: 'retry' })
    await waitLive(f.id, 's3', again)
    expect(view(f.id, again)).toMatchObject({ phase: 'running', worktree: wt, setup: { status: 'ok' } })
    expect(creates).toBe(1)
  })

  it('a failed include copy undoes the new worktree and branch; retry starts clean', async () => {
    let failCopy = true
    const failing: GitOps = {
      ...git,
      async copyIncludes(gitRoot, worktreeRoot) {
        if (failCopy) throw new Error('disk full')
        return git.copyIncludes(gitRoot, worktreeRoot)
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
    expect(view(f.id).worktree).toBeUndefined()
    expect(await exists(path.join(home, 'worktrees', project.id, 'csv-export'))).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv-export'], { cwd: repo })).stdout.trim()).toBe('')

    failCopy = false
    await runner.act(f.id, { type: 'retry' })
    await waitLive(f.id, 's3')
    expect(view(f.id)).toMatchObject({ phase: 'running', worktree: { branch: 'sennit/csv-export' } })
  })

  it('names a failed cleanup after a failed include copy', async () => {
    const failing: GitOps = {
      ...git,
      async copyIncludes() { throw new Error('disk full') },
      async deleteBranch() { throw new Error('branch locked') },
    }
    await runner.shutdown()
    runner = await load(failing)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const blocked = await waitFor(() => view(f.id).blocked, 'blocked')
    expect(blocked.detail).toContain('disk full')
    expect(blocked.detail).toContain('(Sennit could not remove the new worktree: branch locked)')
  })

  it('runs the setup command and copies included files', async () => {
    await fs.writeFile(path.join(repo, 'x.env'), 'SECRET=1\n')
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'x.env\n')
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\',\'1\')"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await waitLive(f.id, 's3')
    const wt = view(f.id).worktree!
    expect(view(f.id).setup).toMatchObject({ status: 'ok', command: settings.workflow.projects[project.id].setupCommand })
    expect(await fs.readFile(path.join(wt.sessionCwd, 'setup.txt'), 'utf8')).toBe('1')
    expect(await fs.readFile(path.join(wt.path, 'x.env'), 'utf8')).toBe('SECRET=1\n')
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
    const { f } = await toImplementer()
    await runner.remove(f.id, { removeWorktree: true })
    expect(await branchListed('sennit/csv-export')).toBe(true)
    const again = await runner.create(project.id, 'CSV export')
    expect(again.slug).toBe('csv-export-2')
    await tool('s4', 'save_spec', { markdown: '# Spec' })
    await runner.act(again.id, { type: 'plan_it' })
    await waitLive(again.id, 's5')
    await tool('s5', 'save_tasks', { tasks: [planned('a')] })
    await runner.act(again.id, { type: 'start' })
    const live = await waitFor(() => view(again.id).live?.sessionId, 'implementer live')
    expect(view(again.id)).toMatchObject({ phase: 'running', worktree: { branch: 'sennit/csv-export-2' } })
    expect(view(again.id).blocked).toBeUndefined()
    expect(fake.get(live)?.workflow?.kind).toBe('implementer')
  })

  it('a slug whose worktree folder is still there is skipped', async () => {
    await fs.mkdir(path.join(home, 'worktrees', project.id, 'csv-export'), { recursive: true })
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

  it('shutdown during prepare records the worktree, so the restart reuses it', async () => {
    const held = heldWorktree()
    await runner.shutdown()
    runner = await load(held.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await waitFor(() => held.started(), 'createWorktree called')
    const down = runner.shutdown()
    held.open()
    await down

    const again = await load(held.ops)
    const wt = view(f.id, again).worktree
    expect(wt?.branch).toBe('sennit/csv-export')
    expect(view(f.id, again)).toMatchObject({ phase: 'running', paused: { resume: { kind: 'start', session: 'implementer', taskId: 't1' } } })
    expect(fake.created).toHaveLength(2) // no implementer started while closing
    await again.act(f.id, { type: 'resume' })
    await waitLive(f.id, 's3', again)
    expect(fake.created[2].cwd).toBe(wt!.sessionCwd)
    expect(held.creates()).toBe(1)
  })

  it('remove during prepare waits for it and removes the worktree it made', async () => {
    const held = heldWorktree()
    await runner.shutdown()
    runner = await load(held.ops)
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    await waitFor(() => held.started(), 'createWorktree called')
    const removing = runner.remove(f.id, { removeWorktree: true })
    held.open()
    await removing
    expect(await exists(path.join(home, 'worktrees', project.id, 'csv-export'))).toBe(false)
    expect(await branchListed('sennit/csv-export')).toBe(true) // the branch is kept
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
    const removing = runner.remove(f.id, { removeWorktree: false })
    fake.hold = undefined
    g.open()
    await removing
    expect(fake.removed.sort()).toEqual(['s1', 's2'])
    expect(fake.get('s2')).toBeUndefined()
  })

  it('remove stops the sessions before removing the worktree they run in', async () => {
    const { f, wt } = await toImplementer()
    // Stands in for Claude: a process whose cwd is the worktree, which Windows won't let git delete.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: wt.sessionCwd, stdio: 'ignore' })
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
    await runner.remove(f.id, { removeWorktree: true })
    expect(await exists(wt.path)).toBe(false)
    expect(runner.get(f.id)).toBeUndefined()
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
  })

  it('remove during setup stops the setup before removing the worktree', async () => {
    settings.workflow.projects[project.id] = { setupCommand: 'node -e "setTimeout(() => {}, 60000)"' }
    const f = await toPlanReview()
    await runner.act(f.id, { type: 'start' })
    const wt = await waitFor(() => view(f.id).worktree, 'worktree')
    expect(view(f.id).setup?.status).toBe('running')
    await runner.remove(f.id, { removeWorktree: true })
    expect(await exists(wt.path)).toBe(false)
    expect(runner.get(f.id)).toBeUndefined()
  })

  it('waits for a pending review write before deleting the feature folder', async () => {
    const { f, wt } = await toImplementer()
    await commitIn(wt.sessionCwd, 'a.txt')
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
      const removing = runner.remove(f.id, { removeWorktree: false }).then(() => { done = true })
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

  it('deletes the feature and reports a worktree it could not remove', async () => {
    const gitText = "contains modified or untracked files, use --force to delete it"
    const failing: GitOps = { ...git, async removeWorktree() { throw new Error(gitText) } }
    await runner.shutdown()
    runner = await load(failing)
    const { f, wt } = await toImplementer()
    const result = await runner.remove(f.id, { removeWorktree: true })
    expect(result.worktreeError).toContain(wt.path)
    expect(result.worktreeError).toContain(gitText)
    expect(result.worktreeError).toContain(`the branch ${wt.branch} is kept`)
    expect(runner.get(f.id)).toBeUndefined()
    expect(runner.list().some((x) => x.id === f.id)).toBe(false)
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
    expect(fake.removed.sort()).toEqual(['s1', 's2', 's3'])
    expect(events).toContainEqual({ type: 'feature.removed', featureId: f.id })
    await git.removeWorktree(repo, wt.path, { force: true })
  })

  it('remove deletes the store folder and the worktree, keeps the branch', async () => {
    const { f, wt } = await toImplementer()
    const meta = metaOf('s1')
    await runner.remove(f.id, { removeWorktree: true })
    expect(await exists(wt.path)).toBe(false)
    expect(await exists(featureDir(home, project.id, f.id))).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv-export'], { cwd: repo })).stdout).toContain('sennit/csv-export')
    expect(events).toContainEqual({ type: 'feature.removed', featureId: f.id })
    expect(fake.removed.sort()).toEqual(['s1', 's2', 's3'])
    expect(runner.get(f.id)).toBeUndefined()
    expect(runner.launchFor(meta)).toBeUndefined()
  })
})
