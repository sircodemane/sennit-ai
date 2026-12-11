import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '../db/db.ts'
import type { ToolHost, ToolResult } from '../claude/connection.ts'
import type { WorkflowLaunch } from '../sessions/manager.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { cloneDir, samePath, snapshotDir } from '../paths.ts'
import type { NewSessionRequest, ProjectInfo, SendMode, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
import {
  ROLE_OF, featureProgress, formatRef, isExternalRef, parseRef, pushPending, setupCommandFor, workflowGatesFor,
  type CloneInfo, type DiffFile, type Feature, type FeatureAction, type FeatureView, type ReviewRecord, type SessionKind, type Task,
  type TaskLink, type WorkflowRole,
} from '../../shared/workflow.ts'
import { checkExternal, dependentsOf, depStatesFor, sameRepo, type World } from './deps.ts'
import { parseDiff } from './diff.ts'
import { git as defaultGit, type GitOps } from './git.ts'
import { NOT_LIVE, step, type Ctx, type Effect, type MachineEvent, type StepResult } from './machine.ts'
import { briefPath, firstMessage, type MessageInput } from './messages.ts'
import { FeatureStore, slugify } from './store.ts'
import { editTasks, seqOf, validatePlan } from './tasks.ts'
import { allowedToolsFor, parseToolCall, toolDefs, type ToolCall } from './tools.ts'

/** The part of SessionManager the runner uses (tests pass a fake). */
export type WorkflowSessions = {
  create(req: NewSessionRequest): Promise<SessionSummary>
  send(id: string, text: string, mode: SendMode): string
  interrupt(id: string, opts?: { stopTasks?: boolean }): Promise<void>
  remove(id: string): Promise<void>
  get(id: string): SessionSummary | undefined
}

export type RunnerDeps = {
  home: string
  db: Db
  projects: { get(id: string): ProjectInfo | undefined }
  settings(): Settings
  sessions: WorkflowSessions
  broadcast(e: ServerEvent): void
  git?: GitOps
  now?(): string
}

/** One feature in memory. `queue` serializes every job on it; `setup` is the running setup command, if any. */
type Entry = {
  feature: Feature
  tasks: Task[]
  queue: Promise<unknown>
  setup?: { cancel(): void; done: Promise<unknown> }
  /** Bumped by each start_session effect; a start that is no longer the latest is stale. */
  startSeq: number
  /** The running prepare and start_session effects, each including the apply of the event it reports. */
  inflight: Set<Promise<void>>
  /** Set while removing (and for every feature at shutdown): no new effects start and no new input is taken. */
  stopping: boolean
  removed: boolean
  /** Settles once every review write started so far is done; a fixer that was not handed its review reads it after. */
  reviewWrites: Promise<void>
  /** Each push effect runs after the one before, so a late result for an older commit never lands after a newer one. Never rejects. */
  pushChain: Promise<void>
}

function newEntry(feature: Feature, tasks: Task[]): Entry {
  return {
    feature, tasks, queue: Promise.resolve(), startSeq: 0, inflight: new Set(), stopping: false, removed: false,
    reviewWrites: Promise.resolve(), pushChain: Promise.resolve(),
  }
}

async function pathExists(p: string): Promise<boolean> {
  return fs.lstat(p).then(() => true, (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return false
    throw err
  })
}

const errorText =(err: unknown): string => (err instanceof Error ? err.message : String(err))
const SHUTTING_DOWN = 'Sennit is shutting down.'
const REMOVING = 'Sennit is removing this feature.'

function sessionTitle(f: Feature, kind: SessionKind, task?: Task): string {
  return task ? `${f.title} · task ${task.order} · ${kind}` : `${f.title} · ${kind}`
}

/** What other features see of this one: a change here is worth telling its dependents about. */
const outline = (f: Feature, tasks: Task[]): string => JSON.stringify([f.phase, tasks.map((t) => [t.id, t.status])])

/**
 * What landing the feature's branch needs, from its tasks' links: one note per upstream branch (the newest commit,
 * by task order, wins), in task order, with a second note when the upstream repo is a submodule here.
 */
export function landingNotes(tasks: Task[]): string[] {
  const byBranch = new Map<string, TaskLink>()
  for (const t of [...tasks].sort((a, b) => a.order - b.order)) for (const l of t.links ?? []) byBranch.set(l.upstreamBranch, l)
  const out: string[] = []
  for (const l of byBranch.values()) {
    out.push(l.mode === 'stack'
      ? `Contains ${l.upstreamBranch}; land after it.`
      : `Uses ${l.upstreamTitle} work on ${l.upstreamBranch}, not in a release yet. Land ${l.upstreamTitle} first.`)
    if (l.submodule !== undefined) {
      out.push(`The submodule ${l.submodule} may point at ${l.commit.slice(0, 7)}, which is only in Sennit's clone and your project folder's ${l.upstreamBranch}.`)
    }
  }
  return out
}

export class WorkflowRunner {
  private readonly deps: RunnerDeps
  private readonly git: GitOps
  private readonly store: FeatureStore
  private readonly features = new Map<string, Entry>()
  /**
   * Sessions the runner interrupted whose turn has not ended since. The turn an interrupt ends is marked stopped, and
   * that end is not a stop without finishing: a Resume may have landed before it. Cleared at the session's next turn end.
   */
  private readonly interrupted = new Set<string>()
  private closing = false
  /**
   * Snapshot folders a link or the clean-up is using: how many hold each, and the chain their work on it runs on, one
   * at a time. The clean-up leaves a held folder alone; a link holds its folder until its result is applied.
   */
  private readonly snapshotHolds = new Map<string, { users: number; chain: Promise<unknown> }>()

  private constructor(deps: RunnerDeps) {
    this.deps = deps
    this.git = deps.git ?? defaultGit
    this.store = new FeatureStore(deps.db)
  }

  /**
   * Reads the store and applies `restarted` to each feature: agent work comes back paused. Every feature is in memory
   * and has its `restarted` queued first, so a dependent sees the whole world and is restarted before any news of it.
   * Then snapshots no task uses any more are deleted.
   */
  static async load(deps: RunnerDeps): Promise<WorkflowRunner> {
    const r = new WorkflowRunner(deps)
    const entries = (await r.store.loadAll()).map(({ feature, tasks }) => newEntry(feature, tasks))
    for (const e of entries) r.features.set(e.feature.id, e)
    await Promise.all(entries.map((e) => r.enqueue(e, () => r.apply(e, { type: 'restarted' })).catch((err) => {
      console.error(`Sennit could not restore feature ${e.feature.id}: ${errorText(err)}`)
    })))
    await r.removeUnusedSnapshots()
    return r
  }

  // ---- reading ----

  list(): FeatureView[] {
    return [...this.features.values()].map((e) => this.view(e)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  get(id: string): FeatureView | undefined {
    const e = this.features.get(id)
    return e && this.view(e)
  }

  async spec(featureId: string, version?: number): Promise<{ version: number; markdown: string } | undefined> {
    const e = this.features.get(featureId)
    if (!e) return undefined
    const v = version ?? e.feature.specVersion
    if (!(v > 0)) return undefined
    const markdown = await this.store.readSpec(e.feature, v)
    return markdown === undefined ? undefined : { version: v, markdown }
  }

  async startText(featureId: string): Promise<string> {
    return this.store.readStart(this.must(featureId).feature)
  }

  async diff(featureId: string, taskId: string): Promise<DiffFile[]> {
    const e = this.must(featureId)
    const t = e.tasks.find((x) => x.id === taskId)
    if (!t) throw new Error(`Unknown task ${taskId}.`)
    const clone = e.feature.clone
    if (!clone || t.startCommit === undefined) return []
    return parseDiff(await this.git.diff(clone.sessionCwd, t.startCommit, t.endCommit ?? 'HEAD'))
  }

  /** How many commits in the clone are not yet in the person's checkout: 0 with no clone. */
  async unpushed(featureId: string): Promise<number> {
    const f = this.must(featureId).feature
    const clone = f.clone
    if (!clone) return 0
    return this.git.countCommits(clone.sessionCwd, f.push?.pushed ?? clone.baseCommit, 'HEAD')
  }

  async reviews(featureId: string, taskId: string): Promise<ReviewRecord[]> {
    return this.store.readReviews(this.must(featureId).feature, taskId)
  }

  // ---- changing ----

  async create(projectId: string, title: string, startText = ''): Promise<FeatureView> {
    this.assertOpen()
    const project = this.deps.projects.get(projectId)
    if (!project?.gitRoot) throw new Error('Features need a git project.')
    const name = typeof title === 'string' ? title.trim() : ''
    if (!name) throw new Error('Give the feature a title.')
    // Checked again with nothing awaited before the feature is added, so two creates at once never share a slug.
    let slug: string
    do slug = await this.uniqueSlug(projectId, project.gitRoot, slugify(name))
    while (this.slugTaken(projectId, slug))
    const now = this.now()
    const feature: Feature = {
      id: randomUUID(), projectId, title: name, slug, createdAt: now, updatedAt: now,
      phase: 'requirements', specVersion: 0, tasksEdited: false, planningSessionIds: [],
    }
    // In memory first, so the new session's launch finds its feature; the queue holds its tool calls until it is recorded.
    const e = newEntry(feature, [])
    this.features.set(feature.id, e)
    let sessionId: string | undefined
    try {
      await this.enqueue(e, async () => {
        await this.store.create(feature, startText)
        const s = await this.deps.sessions.create({
          ...this.sessionDefaults(projectId), projectId, cwd: project.path, title: sessionTitle(feature, 'requirements'),
          workflow: { featureId: feature.id, role: 'requirements', kind: 'requirements' },
          prompt: firstMessage('requirements', { feature, startText }),
        })
        sessionId = s.id
        const saved: Feature = {
          ...feature, requirementsSessionId: s.id,
          live: { kind: 'requirements', sessionId: s.id, toolCalled: false, followUpSent: false },
        }
        await this.store.save(saved, [])
        e.feature = saved
      })
    } catch (err) {
      e.removed = true
      this.features.delete(feature.id)
      if (sessionId !== undefined) await this.deps.sessions.remove(sessionId).catch(() => {})
      await this.store.remove(feature).catch(() => {})
      throw err
    }
    this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
    return this.view(e)
  }

  /** Throws Error(message) when the action is refused. */
  async act(featureId: string, action: FeatureAction): Promise<FeatureView> {
    const e = this.must(featureId)
    if (action.type === 'answer_ask') throw new Error('answer_ask is not supported yet.')
    if (action.type === 'set_tasks') {
      await this.enqueue(e, () => this.setTasks(e, action.tasks, action.confirmRemove === true))
    } else {
      await this.enqueue(e, async () => {
        const r = await this.apply(e, { type: 'action', action })
        if (r.error !== undefined) throw new Error(r.error)
      })
    }
    return this.view(e)
  }

  /** A legacy feature started in a worktree has no clone: nothing is removed from disk for it. */
  async remove(featureId: string, o: { removeClone: boolean }): Promise<{ cloneError?: string }> {
    const e = this.must(featureId)
    if (e.stopping) throw new Error('Sennit is already removing this feature.')
    // A prepare or session start still running must land first, so its clone and session are known here.
    await this.drain(e)
    // From here no new effect starts; what is already running is applied, then the feature is gone.
    e.stopping = true
    const setup = e.setup
    e.setup = undefined
    if (setup) {
      setup.cancel()
      await setup.done
    }
    // A push already running finishes before its clone goes; queued ones see `stopping` and never start.
    await e.pushChain
    await this.drain(e)
    e.removed = true
    this.features.delete(featureId)
    const clone = e.feature.clone
    // Stop Claude before the clone goes: Windows won't delete a folder a running process has as its cwd.
    for (const id of this.sessionIdsOf(e)) await this.deps.sessions.remove(id).catch(() => {})
    let cloneError: unknown
    if (o.removeClone && clone) {
      try {
        await this.git.removeClone(clone.path)
      } catch (err) {
        cloneError = err
      }
    }
    // A review write still running would recreate the folder the store is about to delete.
    await e.reviewWrites
    await this.store.remove(e.feature)
    this.deps.broadcast({ type: 'feature.removed', featureId })
    this.notifyDependents(featureId)
    await this.removeUnusedSnapshots()
    if (cloneError !== undefined) {
      // With no successful push, the project folder never had the branch: don't promise it.
      const kept = e.feature.push?.pushed !== undefined
        ? `the branch ${clone!.branch} in your project folder is kept`
        : 'nothing from it was pushed to your project folder'
      return {
        cloneError: `Sennit deleted the feature but couldn't remove its clone at ${clone!.path}. Delete that folder yourself; ${kept}. (${errorText(cloneError)})`,
      }
    }
    return {}
  }

  /**
   * Stops taking input and starting effects, cancels setups, then lets running prepares, session starts and pushes
   * finish and be saved: a clone made during shutdown is recorded, so the restart reuses it, and a push that landed in
   * the checkout is recorded as pushed. Pushes still queued don't start.
   */
  async shutdown(): Promise<void> {
    this.closing = true
    for (const e of this.features.values()) {
      e.stopping = true
      e.setup?.cancel()
      e.setup = undefined
    }
    await Promise.all([...this.features.values()].map(async (e) => {
      await e.pushChain
      await this.drain(e)
    }))
  }

  /** The person saved settings: each feature looks at its gates again (a push waiting on ask or off may go now). */
  gatesChanged(): void {
    if (this.closing) return
    for (const e of this.features.values()) void this.post(e, { type: 'gates_changed' })
  }

  // ---- session events and tools ----

  /** Maps session events to their feature: a finished turn, or a session that failed. */
  observe(ev: ServerEvent): void {
    if (this.closing) return
    if (ev.type === 'session.event' && ev.envelope.event.type === 'turn.done') {
      const ownStop = this.interrupted.delete(ev.sessionId)
      if (ownStop && ev.envelope.event.stopped) return
      const e = this.entryOfSession(ev.sessionId)
      if (e) this.post(e, { type: 'turn_ended', sessionId: ev.sessionId })
    } else if (ev.type === 'session.updated' && ev.session.state === 'error') {
      const e = this.entryOfSession(ev.session.id, ev.session)
      if (e) this.post(e, { type: 'session_failed', sessionId: ev.session.id, error: ev.session.error ?? 'The session failed.' })
    }
  }

  launchFor(meta: SessionMeta): WorkflowLaunch | undefined {
    const wf = meta.workflow
    if (!wf || !this.features.has(wf.featureId)) return undefined
    const role = wf.role
    const tools: ToolHost = {
      tools: () => toolDefs(role),
      call: (name, args) => this.callTool(wf.featureId, meta.id, role, name, args),
    }
    return { briefFile: briefPath(role), allowedTools: allowedToolsFor(role), tools }
  }

  // ---- the queue ----

  /** Runs `job` after every earlier job on this feature. */
  /** Runs `job` after every earlier job on this feature. Only `internal` jobs are taken while the feature is stopping. */
  private enqueue<T>(e: Entry, job: () => Promise<T>, internal = false): Promise<T> {
    if (!internal && (this.closing || e.stopping)) return Promise.reject(new Error(this.closing ? SHUTTING_DOWN : REMOVING))
    const p = e.queue.then(job)
    e.queue = p.catch(() => {})
    return p
  }

  /**
   * Enqueues an event from an effect or a session. `landing` marks the result of a tracked prepare or session start:
   * it is still applied while the feature is stopping, so nothing it made is lost. Other events are dropped then.
   */
  private post(e: Entry, event: MachineEvent, o: { landing?: boolean } = {}): Promise<void> {
    if (e.removed) {
      if (event.type === 'session_started') this.removeOrphan(event.sessionId)
      return Promise.resolve()
    }
    if (e.stopping && !o.landing) return Promise.resolve()
    return this.enqueue(e, () => this.apply(e, event), true).then(() => {}, (err) => {
      console.error(`Sennit could not apply ${event.type} to feature ${e.feature.id}: ${errorText(err)}`)
    })
  }

  /** Keeps a running prepare or session start on the entry until its result is applied, for `drain`. */
  private track(e: Entry, work: Promise<void>): void {
    const p: Promise<void> = work
      .catch((err) => console.error(`Sennit effect failed for feature ${e.feature.id}: ${errorText(err)}`))
      .then(() => { e.inflight.delete(p) })
    e.inflight.add(p)
  }

  /** Waits until no tracked effect is running and the queue is empty. */
  private async drain(e: Entry): Promise<void> {
    for (;;) {
      if (e.inflight.size > 0) {
        await Promise.all([...e.inflight])
        continue
      }
      const q = e.queue
      await q
      if (e.inflight.size === 0 && e.queue === q) return
    }
  }

  /** A session made for a feature that is gone: remove it, so it doesn't linger in the person's list. */
  private removeOrphan(sessionId: string): void {
    try {
      this.deps.sessions.remove(sessionId).catch(() => {})
    } catch {
      // ignored
    }
  }

  /** Reads the context, steps the machine, saves and broadcasts a change, then starts the effects. Runs inside a job. */
  private async apply(e: Entry, event: MachineEvent): Promise<StepResult> {
    const before = { feature: e.feature, tasks: e.tasks }
    if (e.removed) {
      if (event.type === 'session_started') this.removeOrphan(event.sessionId)
      return { state: before, effects: [], reply: { ok: false, error: 'Sennit no longer has this feature. Stop here.' } }
    }
    // clone_ready brings the clone the first task starts in, so its HEAD is read there.
    const clone = event.type === 'clone_ready' ? event.clone : e.feature.clone
    // Neither a restart nor a settings change needs the clone's HEAD; a clone gone missing must not fail them.
    const ctx = await this.ctx(e, event.type === 'restarted' || event.type === 'gates_changed' ? undefined : clone, event)
    const r = step(before, event, ctx)
    if (JSON.stringify(r.state) !== JSON.stringify(before)) {
      await this.store.save(r.state.feature, r.state.tasks)
      e.feature = r.state.feature
      e.tasks = r.state.tasks
      this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
      if (outline(before.feature, before.tasks) !== outline(e.feature, e.tasks)) this.notifyDependents(e.feature.id)
    }
    if (!e.stopping) for (const effect of r.effects) this.runEffect(e, effect)
    return r
  }

  /**
   * Read inside the job: the time, the live gates, the feature's dependencies and dependents and, once there is a
   * clone, its HEAD and cleanliness. A finished task's change is searched for paths into Sennit's folders.
   */
  private async ctx(e: Entry, clone: CloneInfo | undefined, event: MachineEvent): Promise<Ctx> {
    const world = this.world()
    const ctx: Ctx = {
      now: this.now(), gates: workflowGatesFor(this.deps.settings().workflow, e.feature.projectId),
      deps: depStatesFor(world, e.feature.id), dependents: dependentsOf(world, e.feature.id).map((d) => d.line),
    }
    if (clone) {
      const [head, clean] = await Promise.all([this.git.head(clone.sessionCwd), this.git.isClean(clone.sessionCwd)])
      ctx.head = head
      ctx.clean = clean
      // The task's whole change: a commit that takes the path out again clears it, and a Retry still sees it.
      const live = e.feature.live
      const from = e.tasks.find((t) => t.id === live?.taskId)?.startCommit ?? live?.startHead
      if (event.type === 'task_finished' && from !== undefined) {
        const leak = await this.git.findPaths(clone.sessionCwd, from, 'HEAD', this.homeNeedles())
        if (leak !== undefined) ctx.leak = leak
      }
    }
    return ctx
  }

  /** Sennit's folder in both slash styles: clones and snapshots live under it, so it covers every local link. */
  private homeNeedles(): string[] {
    const home = path.resolve(this.deps.home)
    return [...new Set([home.replaceAll('/', '\\'), home.replaceAll('\\', '/')])]
  }

  private async setTasks(e: Entry, edits: unknown, confirmRemove: boolean): Promise<void> {
    const phase = e.feature.phase
    if (phase === 'planning') throw new Error('Wait for the planner to finish.')
    if (phase !== 'plan_review' && phase !== 'preparing' && phase !== 'running') throw new Error(`set_tasks isn't possible while the feature is ${phase}.`)
    const r = editTasks(e.tasks, edits, { seq: seqOf(e.feature, e.tasks) })
    if (!r.ok) throw new Error(r.errors.join('\n'))
    const world = this.world()
    const errors = checkExternal(world, e.feature.id, r.tasks, e.tasks)
    if (errors.length > 0) throw new Error(errors.join('\n'))
    const removed = e.tasks.filter((t) => !r.tasks.some((n) => n.id === t.id)).map((t) => t.id)
    if (removed.length > 0 && !confirmRemove) {
      const lines = dependentsOf(world, e.feature.id, removed).map((d) => d.line)
      if (lines.length > 0) throw new Error(`${lines.join('; ')}. Confirm to remove them.`)
    }
    const before = outline(e.feature, e.tasks)
    const feature: Feature = { ...e.feature, tasksEdited: true, taskSeq: r.seq, updatedAt: this.now() }
    await this.store.save(feature, r.tasks)
    e.feature = feature
    e.tasks = r.tasks
    this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
    if (outline(e.feature, e.tasks) !== before) this.notifyDependents(e.feature.id)
    // An edit may have dropped a blocked task's dependency, or the blocked task itself: the feature looks again.
    if (phase === 'running') void this.post(e, { type: 'dependencies_changed' })
  }

  /** Every feature here, as the dependency checks see it. */
  private world(): World {
    const w: World = new Map()
    for (const [id, e] of this.features) {
      if (e.removed) continue
      w.set(id, { feature: e.feature, tasks: e.tasks, projectTitle: this.deps.projects.get(e.feature.projectId)?.name ?? '' })
    }
    return w
  }

  /** Tells each feature with a task depending on `featureId` that it changed (or is gone). */
  private notifyDependents(featureId: string): void {
    const ids = new Set(dependentsOf(this.world(), featureId).map((d) => d.featureId))
    for (const id of ids) {
      const d = this.features.get(id)
      if (d && id !== featureId) void this.post(d, { type: 'dependencies_changed' })
    }
  }

  /**
   * Deletes folders under `<home>/snapshots/` that no task's link names and no running link holds. Each is checked
   * and removed on the folder's own chain, so a link that starts meanwhile makes it again after. Errors are logged.
   */
  private async removeUnusedSnapshots(): Promise<void> {
    const root = path.join(this.deps.home, 'snapshots')
    const linked = (dir: string) => [...this.features.values()].some((e) => e.tasks.some((t) => t.links?.some((l) => l.path !== undefined && samePath(l.path, dir))))
    const list = (dir: string) => fs.readdir(dir, { withFileTypes: true }).then((d) => d.filter((x) => x.isDirectory()).map((x) => x.name), () => [] as string[])
    for (const featureDir of await list(root)) {
      for (const commit of await list(path.join(root, featureDir))) {
        const dir = path.join(root, featureDir, commit)
        if (linked(dir) || this.snapshotHolds.has(path.resolve(dir))) continue // in use: never waited on
        const hold = this.holdSnapshot(dir)
        try {
          await hold.run(async (users) => {
            if (users === 1 && !linked(dir)) await this.git.removeSnapshot(dir)
          })
        } catch (err) {
          console.error(`Sennit could not remove the unused snapshot ${dir}: ${errorText(err)}`)
        } finally {
          hold.release()
        }
      }
      await fs.rmdir(path.join(root, featureDir)).catch(() => {}) // only when it is empty
    }
  }

  // ---- effects: started after the job's state is saved; they report back by posting events ----

  private runEffect(e: Entry, effect: Effect): void {
    const feature = e.feature
    const tasks = e.tasks
    switch (effect.kind) {
      case 'start_session':
        this.track(e, this.startSession(e, feature, tasks, effect.session, effect.taskId, effect.review))
        return
      case 'send':
        this.sendTo(e, effect.sessionId, effect.text, effect.mode ?? 'next')
        return
      case 'interrupt':
        this.interruptQuietly(effect.sessionId)
        return
      case 'prepare':
        this.track(e, this.prepare(e, feature))
        return
      case 'link':
        this.track(e, this.link(e, feature, tasks, effect.taskId))
        return
      case 'run_setup':
        this.runSetup(e, feature)
        return
      case 'push':
        e.pushChain = e.pushChain.then(() => this.push(e)).catch((err) => {
          console.error(`Sennit could not push feature ${e.feature.id}: ${errorText(err)}`)
        })
        return
      case 'write_review': {
        const write = this.store.writeReview(feature, effect.taskId, effect.review).then(() => {}, (err) => {
          console.error(`Sennit could not save a review for feature ${feature.id}: ${errorText(err)}`)
        })
        e.reviewWrites = Promise.all([e.reviewWrites, write]).then(() => {})
        return
      }
      case 'start_assessor':
        console.log('start_assessor is not wired yet')
        return
    }
  }

  private async startSession(
    e: Entry, f: Feature, tasks: Task[], kind: SessionKind, taskId: string | undefined, review: ReviewRecord | undefined,
  ): Promise<void> {
    const seq = ++e.startSeq
    let event: MachineEvent
    try {
      const project = this.deps.projects.get(f.projectId)
      if (!project) throw new Error(`Unknown project: ${f.projectId}`)
      const task = taskId === undefined ? undefined : tasks.find((t) => t.id === taskId)
      if (taskId !== undefined && !task) throw new Error(`Unknown task ${taskId}.`)
      const cwd = task ? f.clone?.sessionCwd : project.path
      if (!cwd) throw new Error('The feature has no clone yet.')
      const prompt = firstMessage(kind, await this.messageInput(e, f, tasks, kind, task, review))
      const s = await this.deps.sessions.create({
        ...this.sessionDefaults(f.projectId), projectId: f.projectId, cwd, title: sessionTitle(f, kind, task),
        workflow: { featureId: f.id, ...(taskId !== undefined ? { taskId } : {}), role: ROLE_OF[kind], kind }, prompt,
      })
      event = { type: 'session_started', sessionId: s.id }
    } catch (err) {
      event = { type: 'session_failed', error: errorText(err) }
    }
    if (seq !== e.startSeq) {
      // A newer start replaced this one (e.g. Re-plan twice quickly). Never let it claim the new live step.
      // While stopping, nothing would ever clean it up, so it is removed instead.
      if (event.type === 'session_started') {
        if (e.stopping) this.removeOrphan(event.sessionId)
        else this.interruptQuietly(event.sessionId)
      }
      return
    }
    return this.post(e, event, { landing: true })
  }

  /**
   * What the first message needs, read from the store and the clone. A fixer answers `review` when the machine handed
   * it over; a fixer started later (Retry, Resume) reads the task's latest review once every pending write is done.
   */
  private async messageInput(
    e: Entry, f: Feature, tasks: Task[], kind: SessionKind, task: Task | undefined, review: ReviewRecord | undefined,
  ): Promise<MessageInput> {
    const input: MessageInput = { feature: f }
    if (kind === 'requirements') {
      input.startText = await this.store.readStart(f)
      return input
    }
    input.spec = await this.store.readSpec(f)
    if (!task) return input
    input.task = task
    const ordered = [...tasks].sort((a, b) => a.order - b.order)
    input.earlier = ordered.filter((t) => t.order < task.order && (t.status === 'approved' || t.status === 'skipped'))
    if (kind === 'implementer' || kind === 'fixer') {
      const latest = new Map<string, TaskLink>()
      for (const t of ordered) for (const l of t.links ?? []) latest.set(l.upstreamBranch, l)
      if (latest.size > 0) input.links = [...latest.values()]
    }
    if (kind === 'fixer') input.review = review ?? await this.latestReview(e, f, task)
    if (kind === 'reviewer' || (kind === 'implementer' && task.pass > 1)) {
      const clone = f.clone
      if (clone && task.startCommit !== undefined) {
        input.diff = { command: `git diff ${task.startCommit}..HEAD`, text: await this.git.diff(clone.sessionCwd, task.startCommit, 'HEAD') }
      }
    }
    return input
  }

  /** The record of the task's latest review summary, once every review write still running is done. */
  private async latestReview(e: Entry, f: Feature, task: Task): Promise<ReviewRecord | undefined> {
    await e.reviewWrites
    const last = task.reviews.at(-1)
    if (!last) return undefined
    return (await this.store.readReviews(f, task.id)).find((r) => r.pass === last.pass && r.round === last.round)
  }

  private sendTo(e: Entry, sessionId: string, text: string, mode: SendMode): void {
    try {
      this.deps.sessions.send(sessionId, text, mode)
    } catch (err) {
      this.post(e, { type: 'session_failed', sessionId, error: errorText(err) })
    }
  }

  /** A session a pause already stopped may be interrupted again; any error is ignored. */
  private interruptQuietly(sessionId: string): void {
    this.interrupted.add(sessionId)
    try {
      this.deps.sessions.interrupt(sessionId, { stopTasks: true }).catch(() => {})
    } catch {
      // ignored
    }
  }

  private async prepare(e: Entry, f: Feature): Promise<void> {
    let event: MachineEvent
    try {
      let clone = f.clone
      if (!clone) {
        const project = this.deps.projects.get(f.projectId)
        if (!project?.gitRoot) throw new Error('Features need a git project.')
        clone = await this.git.createClone({
          projectPath: project.path, gitRoot: project.gitRoot, clonePath: cloneDir(this.deps.home, f.projectId, f.slug), branch: `sennit/${f.slug}`,
        })
        await this.copyIncludesOrUndo(project.gitRoot, clone)
      }
      const setupCommand = setupCommandFor(this.deps.settings().workflow, f.projectId)
      event = { type: 'clone_ready', clone, ...(setupCommand !== undefined ? { setupCommand } : {}) }
    } catch (err) {
      event = { type: 'prepare_failed', error: errorText(err) }
    }
    return this.post(e, event, { landing: true })
  }

  /** Holds a snapshot folder: `run` does work on it after earlier holders' work, given how many hold it then. */
  private holdSnapshot(dir: string): { run<T>(work: (users: number) => Promise<T>): Promise<T>; release(): void } {
    const key = path.resolve(dir)
    let h = this.snapshotHolds.get(key)
    if (!h) {
      h = { users: 0, chain: Promise.resolve() }
      this.snapshotHolds.set(key, h)
    }
    const held = h
    held.users += 1
    let released = false
    return {
      run: (work) => {
        const p = held.chain.then(() => work(held.users))
        held.chain = p.catch(() => {})
        return p
      },
      release: () => {
        if (released) return
        released = true
        held.users -= 1
        if (held.users === 0 && this.snapshotHolds.get(key) === held) this.snapshotHolds.delete(key)
      },
    }
  }

  /**
   * Brings the work of each task the task depends on in other features into this clone, at the upstream's approved
   * commit: merged onto this branch when both are one repo, else checked out read-only as a snapshot. Safe to run
   * again after a restart: a merged commit is not merged twice and an existing snapshot is reused. The approved commit
   * is the upstream's push target when it contains the depended-on task's end commit, else that end commit.
   * Snapshot folders stay held until the result is applied, so neither the clean-up nor another link disturbs them.
   */
  private async link(e: Entry, f: Feature, tasks: Task[], taskId: string): Promise<void> {
    let event: MachineEvent
    const holds: ReturnType<WorkflowRunner['holdSnapshot']>[] = []
    try {
      const task = tasks.find((t) => t.id === taskId)
      if (!task) throw new Error(`Unknown task ${taskId}.`)
      const clone = f.clone
      if (!clone) throw new Error('The feature has no clone yet.')
      const gitRoot = this.deps.projects.get(f.projectId)?.gitRoot
      if (!gitRoot) throw new Error("Sennit can't find this feature's project.")
      const here = { gitRoot, url: await this.git.remoteUrl(gitRoot) }
      const links: TaskLink[] = []
      let conflict: string | undefined
      for (const ref of task.dependsOn.filter(isExternalRef)) {
        const p = parseRef(ref)
        const up = p && this.features.get(p.featureId)
        if (!p || !up || up.removed) throw new Error(`Sennit no longer has the feature ${ref} names.`)
        const upClone = up.feature.clone
        if (!upClone) throw new Error(`${up.feature.title} has no clone.`)
        const end = up.tasks.find((t) => t.id === p.taskId)?.endCommit
        const target = up.feature.push?.target
        const commit = target !== undefined && (end === undefined || await this.git.isAncestor(upClone.path, end, target)) ? target : end
        if (commit === undefined) throw new Error(`${up.feature.title} has no approved commit for ${ref}.`)
        const upRoot = this.deps.projects.get(up.feature.projectId)?.gitRoot
        if (!upRoot) throw new Error(`Sennit can't find the project of ${up.feature.title}.`)
        const there = { gitRoot: upRoot, url: await this.git.remoteUrl(upRoot) }
        const base = { ref, commit, upstreamTitle: up.feature.title, upstreamBranch: upClone.branch }
        if (sameRepo(here, there)) {
          const r = await this.git.stackMerge({
            clonePath: clone.path, source: upClone.path, commit, message: `Merge ${upClone.branch} (${commit.slice(0, 7)}) for ${task.title}`,
          })
          if (!r.ok) {
            conflict = `Merging ${upClone.branch} conflicts in: ${r.files.join(', ')}. Resolve it in ${clone.path} and Retry, or remove the dependency.`
            break
          }
          links.push({ ...base, mode: 'stack' })
        } else {
          const hold = this.holdSnapshot(snapshotDir(this.deps.home, up.feature.id, commit))
          holds.push(hold)
          const dir = await hold.run(() => this.git.snapshot({ source: upClone.path, commit, dir: snapshotDir(this.deps.home, up.feature.id, commit) }))
          const submodule = there.url !== undefined ? await this.git.submodulePathFor(clone.path, there.url) : undefined
          links.push({ ...base, mode: 'snapshot', path: dir, ...(submodule !== undefined ? { submodule } : {}) })
        }
      }
      event = conflict !== undefined
        ? { type: 'upstream_linked', taskId, ok: false, reason: 'stack_conflict', detail: conflict }
        : { type: 'upstream_linked', taskId, ok: true, links }
    } catch (err) {
      event = { type: 'upstream_linked', taskId, ok: false, reason: 'link_failed', detail: errorText(err) }
    }
    try {
      await this.post(e, event, { landing: true })
    } finally {
      for (const h of holds) h.release()
    }
  }

  /**
   * Copies the included files into a clone this prepare just made. On failure it deletes that clone (its branch was
   * never pushed, so the checkout has nothing to undo), so Retry starts clean, and throws naming the copy failure.
   */
  private async copyIncludesOrUndo(gitRoot: string, clone: CloneInfo): Promise<void> {
    try {
      await this.git.copyIncludes(gitRoot, clone.path)
    } catch (err) {
      let message = `Sennit could not copy the .worktreeinclude files: ${errorText(err)}`
      try {
        await this.git.removeClone(clone.path)
      } catch (cleanup) {
        message += ` (Sennit could not remove the new clone: ${errorText(cleanup)})`
      }
      throw new Error(message)
    }
  }

  /**
   * Pushes the feature's push target, as it is now, to its branch in the checkout. Runs on `pushChain`, one at a time;
   * nothing starts once the feature is stopping. The result is applied even while stopping, so a push that landed in
   * the checkout is never forgotten.
   */
  private async push(e: Entry): Promise<void> {
    const f = e.feature
    const commit = f.push?.target
    if (e.stopping || commit === undefined || !pushPending(f)) return
    let event: MachineEvent
    try {
      const gitRoot = this.deps.projects.get(f.projectId)?.gitRoot
      if (!gitRoot) throw new Error("Sennit can't find this feature's project.")
      const clone = f.clone
      if (!clone) throw new Error('The feature has no clone yet.')
      await this.git.pushBack({ clonePath: clone.path, gitRoot, commit, branch: clone.branch })
      event = { type: 'push_finished', commit, ok: true }
    } catch (err) {
      event = { type: 'push_finished', commit, ok: false, error: errorText(err) }
    }
    return this.post(e, event, { landing: true })
  }

  private runSetup(e: Entry, f: Feature): void {
    const command = f.setup?.command
    const cwd = f.clone?.sessionCwd
    if (!command || !cwd) {
      this.post(e, { type: 'setup_finished', ok: false, output: 'Sennit has no setup command or clone to run it in.' })
      return
    }
    e.setup?.cancel()
    const handle = this.git.runSetup(command, cwd)
    e.setup = handle
    void handle.done.then((r) => {
      if (e.setup === handle) e.setup = undefined
      this.post(e, { type: 'setup_finished', ok: r.ok, output: r.output })
    })
  }

  // ---- tool calls ----

  private async callTool(featureId: string, sessionId: string, role: WorkflowRole, name: string, args: unknown): Promise<ToolResult> {
    const parsed = parseToolCall(role, name, args)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const e = this.features.get(featureId)
    if (!e) return { ok: false, error: 'Sennit no longer has this feature. Stop here.' }
    try {
      return await this.enqueue(e, () => this.toolJob(e, sessionId, parsed.call))
    } catch (err) {
      return { ok: false, error: `Sennit could not handle this call: ${errorText(err)}` }
    }
  }

  private async toolJob(e: Entry, sessionId: string, call: ToolCall): Promise<ToolResult> {
    let event: MachineEvent
    switch (call.tool) {
      // These three change no feature state, so the machine never sees them.
      case 'list_features': return this.listFeatures(e)
      case 'read_feature': return this.readFeature(call.featureId)
      case 'register_link': return this.registerLink(e, sessionId, call.paths)
      case 'save_spec': {
        const f = e.feature
        let version = f.specVersion
        // Only the live requirements session writes the spec; anyone else gets the machine's refusal.
        if (f.phase === 'requirements' && f.live?.kind === 'requirements' && f.live.sessionId === sessionId) {
          version = await this.store.saveSpec(f, call.markdown)
        }
        event = { type: 'spec_saved', sessionId, version }
        break
      }
      case 'save_tasks': {
        const v = validatePlan(call.tasks, { seq: seqOf(e.feature, e.tasks) })
        const errors = v.ok ? checkExternal(this.world(), e.feature.id, v.tasks) : v.errors
        if (!v.ok || errors.length > 0) return { ok: false, error: `Sennit could not save these tasks:\n- ${errors.join('\n- ')}` }
        event = { type: 'tasks_saved', sessionId, tasks: v.tasks, seq: v.seq }
        break
      }
      case 'finish_task':
        event = { type: 'task_finished', sessionId, summary: call.summary }
        break
      case 'announce':
      case 'request_task':
      case 'report_assessment':
        return { ok: false, error: 'Sennit does not handle this tool yet.' }
      case 'report_review':
        event = { type: 'review_reported', sessionId, result: call.result, issues: call.issues }
        break
    }
    const r = await this.apply(e, event)
    return r.reply ?? { ok: false, error: 'Sennit could not handle this call: no reply.' }
  }

  private listFeatures(caller: Entry): ToolResult {
    const rows = [...this.features.values()].filter((o) => o !== caller && !o.removed).map((o) => ({
      id: o.feature.id,
      project: this.deps.projects.get(o.feature.projectId)?.name ?? '',
      projectPath: this.deps.projects.get(o.feature.projectId)?.path ?? '',
      title: o.feature.title, phase: o.feature.phase, progress: featureProgress(this.view(o)),
    }))
    return { ok: true, text: JSON.stringify(rows, null, 2) }
  }

  private async readFeature(featureId: string): Promise<ToolResult> {
    const o = this.features.get(featureId)
    if (!o || o.removed) return { ok: false, error: 'Sennit has no feature with that id. Call list_features.' }
    const f = o.feature
    const clone = f.clone
    const changedFiles = clone
      ? await this.git.changedFiles(clone.sessionCwd, clone.baseCommit, f.push?.target ?? 'HEAD').catch(() => [])
      : []
    const tasks = [...o.tasks].sort((a, b) => a.order - b.order).map((t) => ({
      ref: formatRef(f.id, t.id), title: t.title, want: t.want, areas: t.areas, status: t.status, summary: t.summary,
    }))
    const text = JSON.stringify({
      id: f.id, project: this.deps.projects.get(f.projectId)?.name ?? '', title: f.title, phase: f.phase,
      spec: await this.store.readSpec(f), tasks, changedFiles,
    }, null, 2)
    return { ok: true, text }
  }

  private async registerLink(e: Entry, sessionId: string, paths: string[]): Promise<ToolResult> {
    const live = e.feature.live
    const clone = e.feature.clone
    if (!clone || !live || (live.kind !== 'implementer' && live.kind !== 'fixer') || live.sessionId !== sessionId) return { ok: false, error: NOT_LIVE }
    try {
      // The agent's relative paths mean its own folder, which is below the clone's root when the project is a subfolder.
      await this.git.excludeLocal(clone.path, paths.map((p) => path.resolve(clone.sessionCwd, p)))
    } catch (err) {
      return { ok: false, error: errorText(err) }
    }
    return { ok: true, text: `Registered ${paths.length} link file(s). Sennit keeps them out of git.` }
  }

  // ---- helpers ----

  private view(e: Entry): FeatureView {
    return {
      ...structuredClone(e.feature), tasks: structuredClone(e.tasks),
      gates: workflowGatesFor(this.deps.settings().workflow, e.feature.projectId),
      landing: landingNotes(e.tasks), inbound: [],
    }
  }

  private must(featureId: string): Entry {
    const e = this.features.get(featureId)
    if (!e) throw new Error(`Unknown feature: ${featureId}`)
    return e
  }

  private entryOfSession(sessionId: string, summary?: SessionSummary): Entry | undefined {
    const wf = this.deps.sessions.get(sessionId)?.workflow ?? summary?.workflow
    return wf ? this.features.get(wf.featureId) : undefined
  }

  private sessionIdsOf(e: Entry): string[] {
    const ids = new Set<string>()
    const f = e.feature
    if (f.requirementsSessionId) ids.add(f.requirementsSessionId)
    for (const id of f.planningSessionIds) ids.add(id)
    if (f.live?.sessionId) ids.add(f.live.sessionId)
    if (f.paused?.resume.kind === 'message') ids.add(f.paused.resume.sessionId)
    for (const t of e.tasks) for (const s of t.sessions) ids.add(s.sessionId)
    return [...ids]
  }

  /**
   * The first of `base`, `base-2`, ... that no feature here uses and whose branch (in the checkout) and clone folder
   * don't exist: removing a feature keeps its pushed branch (and maybe its folder), and Start refuses to reuse either.
   */
  private async uniqueSlug(projectId: string, gitRoot: string, base: string): Promise<string> {
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`
      if (this.slugTaken(projectId, slug)) continue
      if (await this.git.branchExists(gitRoot, `sennit/${slug}`)) continue
      if (await pathExists(cloneDir(this.deps.home, projectId, slug))) continue
      return slug
    }
  }

  private slugTaken(projectId: string, slug: string): boolean {
    for (const e of this.features.values()) if (e.feature.projectId === projectId && e.feature.slug === slug) return true
    return false
  }

  private sessionDefaults(projectId: string): Pick<NewSessionRequest, 'model' | 'effort' | 'permissionMode'> {
    const d = this.deps.settings().defaults[projectId] ?? { model: 'default', permissionMode: 'default' as const }
    return { model: d.model, ...(d.effort ? { effort: d.effort } : {}), permissionMode: d.permissionMode }
  }

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString()
  }

  private assertOpen(): void {
    if (this.closing) throw new Error(SHUTTING_DOWN)
  }
}
