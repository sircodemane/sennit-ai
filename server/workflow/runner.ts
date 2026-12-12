import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '../db/db.ts'
import type { ToolHost, ToolResult } from '../claude/connection.ts'
import type { WorkflowLaunch } from '../sessions/manager.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { canonicalPath, cloneDir, samePath, snapshotDir } from '../paths.ts'
import type { NewSessionRequest, ProjectInfo, SendMode, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
import {
  ROLE_OF, featureProgress, formatRef, isExternalRef, parseRef, pushPending, setupCommandFor, workflowGatesFor,
  type CloneInfo, type DiffFile, type Feature, type FeatureAction, type FeatureView, type LandingNote, type MessageBody, type NewFeatureAsk, type PendingRequest,
  type ProposedTask, type ReviewRecord, type SessionKind, type StreamMessage, type Task, type TaskLink, type TaskPatch, type TaskRequestAsk,
  type WorkflowRole,
} from '../../shared/workflow.ts'
import { Batcher } from './batcher.ts'
import { checkExternal, dependentsOf, depStatesFor, placeRequested, sameRepo, type World } from './deps.ts'
import { parseDiff } from './diff.ts'
import { git as defaultGit, type GitOps } from './git.ts'
import { CARD_GONE, NOT_LIVE, step, type Ctx, type Effect, type MachineEvent, type StepResult } from './machine.ts'
import { briefPath, firstMessage, type MessageInput } from './messages.ts'
import { MessageStore } from './messageStore.ts'
import { FeatureStore, slugify } from './store.ts'
import { assessFor, overlapsFor, planDiff, recipientsOf, trailOf } from './stream.ts'
import { editTasks, patchTasks, seqOf, validatePlan } from './tasks.ts'
import { allowedToolsFor, parseToolCall, proposedTask, toolDefs, type AssessmentReport, type ToolCall } from './tools.ts'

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
  /**
   * The home as the person typed it, when `home` has been resolved: the leak check looks for both spellings. `load`
   * resolves `home` itself and defaults this to `home` as given.
   */
  typedHome?: string
  db: Db
  projects: { get(id: string): ProjectInfo | undefined; list(): ProjectInfo[] }
  settings(): Settings
  sessions: WorkflowSessions
  broadcast(e: ServerEvent): void
  git?: GitOps
  now?(): string
  /** How long a feature's messages wait for more before an assessor looks at them, and the longest any waits. */
  assessQuietMs?: number
  assessMaxWaitMs?: number
}

export const ASSESS_QUIET_MS = 30_000
export const ASSESS_MAX_WAIT_MS = 120_000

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
  /** The feature's own changed files, for the approved tasks' end commits joined as `key`. */
  ownFiles?: { key: string; files: string[] }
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
const NOTHING_SENT = 'No other feature depends on this one; nothing was sent.'

type Recipient = { featureId: string; assess: 'none' | 'pending' }
type Repo = { gitRoot: string; url?: string }

/** A message's trail: the ids of the chain that led to it, the sender last and only once. */
const trailWith = (trail: string[], senderId: string): string[] => [...trail.filter((id) => id !== senderId), senderId]

function sessionTitle(f: Feature, kind: SessionKind, task?: Task): string {
  return task ? `${f.title} · task ${task.order} · ${kind}` : `${f.title} · ${kind}`
}

/** What other features see of this one: a change here is worth telling its dependents about. */
const outline = (f: Feature, tasks: Task[]): string => JSON.stringify([f.phase, tasks.map((t) => [t.id, t.status])])

/**
 * What landing the feature's branch needs, from its tasks' links: one note per upstream branch (the newest commit,
 * by task order, wins), in task order, with a second note when the upstream repo is a submodule here. The web words
 * them, naming the upstream feature by its id.
 */
export function landingNotes(tasks: Task[]): LandingNote[] {
  const byBranch = new Map<string, TaskLink>()
  for (const t of [...tasks].sort((a, b) => a.order - b.order)) for (const l of t.links ?? []) byBranch.set(l.upstreamBranch, l)
  const out: LandingNote[] = []
  for (const l of byBranch.values()) {
    const featureId = parseRef(l.ref)?.featureId
    out.push(l.mode === 'stack'
      ? { kind: 'stack', branch: l.upstreamBranch }
      : { kind: 'snapshot', ...(featureId !== undefined ? { featureId } : {}), title: l.upstreamTitle, branch: l.upstreamBranch })
    if (l.submodule !== undefined) out.push({ kind: 'submodule', submodule: l.submodule, commit: l.commit, branch: l.upstreamBranch })
  }
  return out
}

/**
 * Sennit's folder (resolved) as the leak check looks for it: clones and snapshots live under it, so it covers every
 * local link. Windows paths are written with either slash; elsewhere a backslash is no separator.
 */
export function homeNeedles(home: string, platform: NodeJS.Platform = process.platform, typed?: string): string[] {
  const spellings = typed === undefined ? [home] : [home, typed] // a path written in the spelling it was typed is a leak too
  if (platform !== 'win32') return [...new Set(spellings)]
  return [...new Set(spellings.flatMap((h) => [h.replaceAll('/', '\\'), h.replaceAll('\\', '/')]))]
}

const GIT_IDENTITY_MISSING = `Git doesn't know who you are in this project, so Claude and Sennit can't commit. Set both, then Retry: git config --global user.name "Your Name" and git config --global user.email you@example.com (or without --global, in this project only).`

export class WorkflowRunner {
  private readonly deps: RunnerDeps
  private readonly git: GitOps
  private readonly store: FeatureStore
  private readonly messages: MessageStore
  /** Each project's remote URL, read once. */
  private readonly remotes = new Map<string, Promise<string | undefined>>()
  private readonly features = new Map<string, Entry>()
  /** The titles of features removed since start-up, by id, so a dependency on one names it. */
  private readonly removedTitles = new Map<string, string>()
  /**
   * Sessions the runner interrupted whose turn has not ended since. The turn an interrupt ends is marked stopped, and
   * that end is not a stop without finishing: a Resume may have landed before it. Cleared at the session's next turn end.
   */
  private readonly interrupted = new Set<string>()
  private closing = false
  /** Each feature's messages waiting for an assessment, gathered into one batch. */
  private readonly batcher: Batcher
  /**
   * Snapshot folders a link or the clean-up is using: how many hold each, and the chain their work on it runs on, one
   * at a time. The clean-up leaves a held folder alone; a link holds its folder until its result is applied.
   */
  private readonly snapshotHolds = new Map<string, { users: number; chain: Promise<unknown> }>()
  /** Counts the work the runner took on: jobs, tracked effects, setup commands, pushes and review writes. `settled` compares it. */
  private workTaken = 0

  private constructor(deps: RunnerDeps) {
    this.deps = deps
    this.git = deps.git ?? defaultGit
    this.store = new FeatureStore(deps.db)
    this.messages = new MessageStore(deps.db)
    this.batcher = new Batcher({
      quietMs: deps.assessQuietMs ?? ASSESS_QUIET_MS, maxWaitMs: deps.assessMaxWaitMs ?? ASSESS_MAX_WAIT_MS,
      fire: (featureId) => this.assessDue(featureId),
    })
  }

  /**
   * Reads the store and applies `restarted` to each feature: agent work comes back paused. Every feature is in memory
   * and has its `restarted` queued first, so a dependent sees the whole world and is restarted before any news of it.
   * Then snapshots no task uses any more are deleted.
   */
  static async load(deps: RunnerDeps): Promise<WorkflowRunner> {
    // One real spelling of the home from here on, so clone and snapshot folders, the snapshot holds, the clean-up's
    // listing and the leak check all agree. The leak check also looks for the spelling it was given.
    const home = await canonicalPath(deps.home)
    const r = new WorkflowRunner({ ...deps, home, typedHome: deps.typedHome ?? path.resolve(deps.home) })
    const entries = (await r.store.loadAll()).map(({ feature, tasks }) => newEntry(feature, tasks))
    for (const e of entries) r.features.set(e.feature.id, e)
    // No assessor runs after a restart: its messages go back to pending, to be assessed on Resume or with the next
    // news. A failed one keeps its claim, for Retry. Nothing is scheduled here.
    const restart = async (e: Entry) => {
      await r.apply(e, { type: 'restarted' })
      if (!e.feature.assessor) r.messages.release(e.feature.id)
    }
    await Promise.all(entries.map((e) => r.enqueue(e, () => restart(e)).catch((err) => {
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

  async create(projectId: string, title: string, startText = '', o: { fromRequest?: Feature['fromRequest'] } = {}): Promise<FeatureView> {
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
      ...(o.fromRequest ? { fromRequest: o.fromRequest } : {}),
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
    if (action.type === 'answer_ask') {
      await this.enqueue(e, () => this.answerAsk(e, action))
    } else if (action.type === 'set_tasks') {
      await this.enqueue(e, () => this.setTasks(e, action.tasks, action.confirmRemove === true))
    } else {
      await this.enqueue(e, async () => {
        const r = await this.apply(e, { type: 'action', action })
        if (r.error !== undefined) throw new Error(r.error)
        // Messages left pending (a restart released them) are assessed once the feature carries on.
        if (action.type === 'resume' && this.messages.toAssess(featureId).length > 0) this.assessSoon(featureId)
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
    this.batcher.cancel(featureId)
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
    this.removedTitles.set(featureId, e.feature.title) // a dependent's lost dependency names it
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
    this.releaseRequests(e)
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
    this.batcher.cancelAll()
    const setups: Promise<unknown>[] = []
    for (const e of this.features.values()) {
      e.stopping = true
      if (e.setup) {
        e.setup.cancel()
        setups.push(e.setup.done)
      }
      e.setup = undefined
    }
    // A cancelled setup is only gone once its kill has finished (Windows locks the clone folder until then).
    await Promise.allSettled(setups)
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

  /**
   * Resolves once the runner has nothing of its own left to do: every feature's queue is empty, no prepare, session
   * start, link, setup command, push or review write is running, and no assessment batch waits (a waiting one starts
   * now, as if its quiet period were over). Work that finishing work schedules is waited for too: it returns only once
   * a whole pass took on nothing new. Claude's sessions are not waited for: what they do next is news from outside.
   * For tests: product code never needs to wait for everything.
   */
  async settled(): Promise<void> {
    for (;;) {
      const taken = this.workTaken
      this.batcher.flush()
      await Promise.all([...this.features.values()].map(async (e) => {
        await this.drain(e)
        await e.setup?.done
        await e.pushChain
        await e.reviewWrites
      }))
      if (this.workTaken === taken && this.batcher.pending() === 0) return
    }
  }

  /** Runs `job` after every earlier job on this feature. Only `internal` jobs are taken while the feature is stopping. */
  private enqueue<T>(e: Entry, job: () => Promise<T>, internal = false): Promise<T> {
    if (!internal && (this.closing || e.stopping)) return Promise.reject(new Error(this.closing ? SHUTTING_DOWN : REMOVING))
    this.workTaken += 1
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
      if (event.type === 'session_started' || event.type === 'assessor_started') this.removeOrphan(event.sessionId)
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
    this.workTaken += 1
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
  private async apply(e: Entry, event: MachineEvent, o: { trail?: string[] } = {}): Promise<StepResult> {
    const before = { feature: e.feature, tasks: e.tasks }
    if (e.removed) {
      if (event.type === 'session_started' || event.type === 'assessor_started') this.removeOrphan(event.sessionId)
      return { state: before, effects: [], reply: { ok: false, error: 'Sennit no longer has this feature. Stop here.' } }
    }
    // clone_ready brings the clone the first task starts in, so its HEAD is read there.
    const clone = event.type === 'clone_ready' ? event.clone : e.feature.clone
    // Neither a restart nor a settings change needs the clone's HEAD; a clone gone missing must not fail them.
    const ctx = await this.ctx(e, event.type === 'restarted' || event.type === 'gates_changed' ? undefined : clone, event)
    const r = step(before, event, ctx)
    const changed = JSON.stringify(r.state) !== JSON.stringify(before)
    if (changed) {
      await this.store.save(r.state.feature, r.state.tasks)
      e.feature = r.state.feature
      e.tasks = r.state.tasks
      this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
    }
    // The effects start first: telling other features reads git, and must not hold up this feature's own work.
    if (!e.stopping) for (const effect of r.effects) this.runEffect(e, effect)
    if (changed) {
      // Messages go out before dependents look again, so a session they start next is handed them.
      await this.afterChange(e, before, o.trail ?? [])
      if (outline(before.feature, before.tasks) !== outline(e.feature, e.tasks)) this.notifyDependents(e.feature.id)
    }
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
      deps: depStatesFor(world, e.feature.id, this.removedTitles),
      // Only open dependents: a re-plan asks first while one of them can still be affected.
      dependents: dependentsOf(world, e.feature.id, undefined, { open: true }).map((d) => d.line),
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

  private homeNeedles(): string[] {
    return homeNeedles(this.deps.home, process.platform, this.deps.typedHome)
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
      const lines = dependentsOf(world, e.feature.id, removed, { open: true }).map((d) => d.line)
      if (lines.length > 0) throw new Error(`${lines.join('; ')}. Confirm to remove them.`)
    }
    const was = { feature: e.feature, tasks: e.tasks }
    const feature: Feature = { ...e.feature, tasksEdited: true, taskSeq: r.seq, updatedAt: this.now() }
    await this.store.save(feature, r.tasks)
    e.feature = feature
    e.tasks = r.tasks
    this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
    await this.afterChange(e, was, [])
    if (outline(e.feature, e.tasks) !== outline(was.feature, was.tasks)) this.notifyDependents(e.feature.id)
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

  // ---- messages between features ----

  /**
   * Stores `body` from `from` for `to`, or else for the features routing picks; nothing is written with no recipient.
   * Each recipient's view is broadcast, and one with an assessment pending gets one soon.
   */
  private send(from: Entry, body: MessageBody, trail: string[], to?: Recipient[]): StreamMessage | undefined {
    const fullTrail = trailWith(trail, from.feature.id)
    const recipients = to ?? recipientsOf(this.world(), from.feature.id, body, fullTrail)
    if (recipients.length === 0) return undefined
    const m = this.messages.add(
      { at: this.now(), from: { featureId: from.feature.id, title: from.feature.title }, trail: fullTrail, body }, recipients,
    )
    for (const r of recipients) {
      const d = this.features.get(r.featureId)
      if (d && !d.removed) this.deps.broadcast({ type: 'feature.updated', feature: this.view(d) })
      if (r.assess === 'pending') this.assessSoon(r.featureId)
    }
    return m
  }

  /** Starts an assessment of the feature's pending messages once they have been quiet a while. */
  private assessSoon(featureId: string): void {
    if (this.closing) return
    this.batcher.poke(featureId)
  }

  /**
   * The batch is due: a job on the feature hands its pending messages to a new assessor. They are claimed only when
   * the machine took them (it starts one assessor at a time); left pending, the next assessment takes them.
   */
  private assessDue(featureId: string): void {
    const e = this.features.get(featureId)
    if (!e || e.removed || e.stopping || this.closing) return
    this.enqueue(e, async () => {
      const messageIds = this.messages.toAssess(featureId).map((m) => m.id)
      if (messageIds.length === 0) return
      const assessmentId = randomUUID()
      const r = await this.apply(e, { type: 'assess_due', assessmentId, messageIds })
      if (r.state.feature.assessor?.id === assessmentId) this.messages.claim(featureId, messageIds, assessmentId)
    }).catch((err) => {
      console.error(`Sennit could not start an assessment for feature ${featureId}: ${errorText(err)}`)
    })
  }

  /**
   * After an assessment is applied: with the `taskRequests` gate on auto, each request it just sized small is accepted
   * as the person would. A refusal is logged and the card stays for the person.
   */
  private async autoAcceptRequests(e: Entry, small: number[]): Promise<void> {
    if (small.length === 0 || workflowGatesFor(this.deps.settings().workflow, e.feature.projectId).taskRequests !== 'auto') return
    const asks = (e.feature.asks ?? []).filter((k): k is TaskRequestAsk => k.kind === 'task_request' && small.includes(k.messageId))
    for (const ask of asks) {
      try {
        await this.acceptRequest(e, ask, ask.task)
      } catch (err) {
        console.error(`Sennit could not add the task ${ask.from.title} asked of feature ${e.feature.id}: ${errorText(err)}`)
      }
    }
  }

  /**
   * What other features hear of a saved change: each newly approved task (and the overlaps its files make), a plan
   * edited once it matters to others, and a new spec version others depend on. Runs inside the feature's job; it reads
   * other features but never waits on their queues. A failure is logged: the change itself is saved.
   */
  private async afterChange(e: Entry, before: { feature: Feature; tasks: Task[] }, trail: string[]): Promise<void> {
    if (e.stopping || e.removed) return
    try {
      const id = e.feature.id
      const fullTrail = trailWith(trail, id)
      const was = new Map(before.tasks.map((t) => [t.id, t]))
      const approved = [...e.tasks].sort((a, b) => a.order - b.order)
        .filter((t) => t.status === 'approved' && was.get(t.id)?.status !== 'approved')
      for (const t of approved) {
        const files = await this.taskFiles(e, t)
        const body: MessageBody = { kind: 'approved', taskId: t.id, taskTitle: t.title, summary: t.summary ?? '', files }
        const to = recipientsOf(this.world(), id, body, fullTrail)
        this.send(e, body, trail, to)
        if (files.length === 0) continue
        for (const o of await this.overlaps(e, files, new Set(to.map((r) => r.featureId)))) {
          const r = this.world().get(o.featureId)
          if (!r) continue
          this.send(e, { kind: 'overlap', taskId: t.id, taskTitle: t.title, files: o.files, matches: o.matches }, trail, [
            { featureId: o.featureId, assess: assessFor(r, 'overlap', fullTrail) },
          ])
        }
      }
      const dependents = dependentsOf(this.world(), id).length > 0
      const diff = planDiff(before.tasks, e.tasks)
      const changed = diff.added.length + diff.removed.length + diff.edited.length > 0
      // Only dependents hear of it (recipientsOf), so with none there is nothing to send.
      if (changed && dependents) {
        this.send(e, { kind: 'plan_changed', ...diff }, trail)
      }
      if (e.feature.specVersion > before.feature.specVersion && dependents) {
        this.send(e, { kind: 'plan_changed', added: [], removed: [], edited: [], specVersion: e.feature.specVersion }, trail)
      }
    } catch (err) {
      console.error(`Sennit could not tell other features about a change to feature ${e.feature.id}: ${errorText(err)}`)
    }
  }

  /** The files one approved task changed, from its own start to its end commit; none if git can't say (logged, and `ok` false). */
  private async taskFiles(e: Entry, t: Task): Promise<string[]> {
    return (await this.readTaskFiles(e, t)).files
  }

  private async readTaskFiles(e: Entry, t: Task): Promise<{ ok: boolean; files: string[] }> {
    const clone = e.feature.clone
    if (!clone || t.startCommit === undefined || t.endCommit === undefined) return { ok: true, files: [] }
    try {
      return { ok: true, files: await this.git.changedFiles(clone.sessionCwd, t.startCommit, t.endCommit) }
    } catch (err) {
      console.error(`Sennit could not read the files task ${t.id} of feature ${e.feature.id} changed: ${errorText(err)}`)
      return { ok: false, files: [] }
    }
  }

  /**
   * The files the feature's approved tasks changed themselves: work stacked in from other features never counts.
   * Cached on the entry until the approved tasks' end commits change; a read git failed is tried again next time.
   */
  private async ownChangedFiles(e: Entry): Promise<string[]> {
    const approved = [...e.tasks].sort((a, b) => a.order - b.order).filter((t) => t.status === 'approved')
    const key = approved.map((t) => t.endCommit ?? '').join(' ')
    if (e.ownFiles?.key === key) return e.ownFiles.files
    const files = new Set<string>()
    let ok = true
    for (const t of approved) {
      const r = await this.readTaskFiles(e, t)
      ok &&= r.ok
      for (const f of r.files) files.add(f)
    }
    if (ok) e.ownFiles = { key, files: [...files] }
    return [...files]
  }

  /** The project's git root and remote URL (read once per project; a failed read is tried again next time), or undefined without a git project. */
  private async repoOf(projectId: string): Promise<Repo | undefined> {
    const gitRoot = this.deps.projects.get(projectId)?.gitRoot
    if (!gitRoot) return undefined
    let url = this.remotes.get(projectId)
    if (!url) {
      const read: Promise<string | undefined> = this.git.remoteUrl(gitRoot).catch((err) => {
        console.error(`Sennit could not read the remote of project ${projectId}: ${errorText(err)}`)
        if (this.remotes.get(projectId) === read) this.remotes.delete(projectId)
        return undefined
      })
      url = read
      this.remotes.set(projectId, url)
    }
    const u = await url
    return u !== undefined ? { gitRoot, url: u } : { gitRoot }
  }

  /** The other live features in the feature's repo. */
  private async sameRepoEntries(e: Entry): Promise<Entry[]> {
    const here = await this.repoOf(e.feature.projectId)
    if (!here) return []
    const out: Entry[] = []
    for (const o of this.features.values()) {
      if (o === e || o.removed || o.feature.phase === 'done') continue
      const there = await this.repoOf(o.feature.projectId)
      if (there && sameRepo(here, there)) out.push(o)
    }
    return out
  }

  /** The same-repo features whose open tasks' areas or own changed files meet `files`, leaving out `skip`. */
  private async overlaps(e: Entry, files: string[], skip: Set<string>): Promise<ReturnType<typeof overlapsFor>> {
    const near = (await this.sameRepoEntries(e)).filter((o) => !skip.has(o.feature.id))
    const ids = new Set(near.map((o) => o.feature.id))
    const changed = new Map<string, string[]>()
    for (const o of near) changed.set(o.feature.id, await this.ownChangedFiles(o))
    return overlapsFor(this.world(), e.feature.id, files, { sameRepo: (_a, b) => ids.has(b), changed, skip })
  }

  /**
   * Deletes folders under `<home>/snapshots/` that no task's link names and no running link holds. Each is checked
   * and removed on the folder's own chain, so a link that starts meanwhile makes it again after. Errors are logged.
   */
  private async removeUnusedSnapshots(): Promise<void> {
    const root = path.join(this.deps.home, 'snapshots') // the home is already real (see `load`)
    // A link records the path as it was spelled when made, so both sides are compared by their real path. A stored
    // path that can't be resolved (a link loop, no permission) is compared as written: it never stops a load or remove.
    const real = (p: string) => canonicalPath(p).catch(() => path.resolve(p))
    const linked = async (dir: string): Promise<boolean> => {
      const realDir = await real(dir)
      for (const e of this.features.values()) {
        for (const t of e.tasks) {
          for (const l of t.links ?? []) {
            if (l.path !== undefined && samePath(await real(l.path), realDir)) return true
          }
        }
      }
      return false
    }
    const list = (dir: string) => fs.readdir(dir, { withFileTypes: true }).then((d) => d.filter((x) => x.isDirectory()).map((x) => x.name), () => [] as string[])
    for (const featureDir of await list(root)) {
      for (const commit of await list(path.join(root, featureDir))) {
        const dir = path.join(root, featureDir, commit)
        if (this.snapshotHolds.has(path.resolve(dir)) || await linked(dir)) continue // in use: never waited on
        const hold = this.holdSnapshot(dir)
        try {
          await hold.run(async (users) => {
            if (users === 1 && !(await linked(dir))) await this.git.removeSnapshot(dir)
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
        this.workTaken += 1
        e.pushChain = e.pushChain.then(() => this.push(e)).catch((err) => {
          console.error(`Sennit could not push feature ${e.feature.id}: ${errorText(err)}`)
        })
        return
      case 'write_review': {
        this.workTaken += 1
        const write = this.store.writeReview(feature, effect.taskId, effect.review).then(() => {}, (err) => {
          console.error(`Sennit could not save a review for feature ${feature.id}: ${errorText(err)}`)
        })
        e.reviewWrites = Promise.all([e.reviewWrites, write]).then(() => {})
        return
      }
      case 'start_assessor':
        this.track(e, this.startAssessor(e, feature, tasks))
        return
      case 'release_assessment':
        // Pending again, with no assessment soon: the next news brings them along.
        this.messages.release(feature.id, effect.assessmentId)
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
      const input = await this.messageInput(e, f, tasks, kind, task, review)
      const s = await this.deps.sessions.create({
        ...this.sessionDefaults(f.projectId), projectId: f.projectId, cwd, title: sessionTitle(f, kind, task),
        workflow: { featureId: f.id, ...(taskId !== undefined ? { taskId } : {}), role: ROLE_OF[kind], kind }, prompt: firstMessage(kind, input),
      })
      // A start a newer one replaced hands nothing over: the newer one is given the same messages.
      if (seq === e.startSeq && kind !== 'reviewer' && input.fromOthers?.length) {
        this.messages.markDelivered(f.id, input.fromOthers.map((m) => m.id), { sessionId: s.id, ...(taskId !== undefined ? { taskId } : {}), at: this.now() })
      }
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
   * Starts a session for the feature's assessor beside the live one, in the clone (or the project folder before there
   * is one), handed its batch of messages, then reports assessor_started or assessor_failed. Its messages stay claimed
   * either way: a failed assessor's Retry assesses them again.
   */
  private async startAssessor(e: Entry, f: Feature, tasks: Task[]): Promise<void> {
    const a = f.assessor
    if (!a) return
    let event: MachineEvent
    try {
      const project = this.deps.projects.get(f.projectId)
      if (!project) throw new Error(`Unknown project: ${f.projectId}`)
      const cwd = f.clone?.sessionCwd ?? project.path
      const messages = await Promise.all(this.messages.get(a.messageIds).map((m) => this.withDiff(m)))
      const live = f.live
      const running = live && (live.kind === 'implementer' || live.kind === 'fixer') ? tasks.find((t) => t.id === live.taskId) : undefined
      const input: MessageInput = {
        feature: f, spec: await this.store.readSpec(f),
        assess: { tasks: [...tasks].sort((x, y) => x.order - y.order), messages, ...(running ? { running } : {}) },
      }
      const s = await this.deps.sessions.create({
        ...this.sessionDefaults(f.projectId), projectId: f.projectId, cwd, title: sessionTitle(f, 'assessor'),
        workflow: { featureId: f.id, role: 'assessor', kind: 'assessor' }, prompt: firstMessage('assessor', input),
      })
      event = { type: 'assessor_started', assessmentId: a.id, sessionId: s.id }
    } catch (err) {
      event = { type: 'assessor_failed', assessmentId: a.id, error: errorText(err) }
    }
    return this.post(e, event, { landing: true })
  }

  /** An approved or overlap message with the sender's change, read from its clone; left out when that can't be read. */
  private async withDiff(m: StreamMessage): Promise<StreamMessage & { diff?: { command: string; text: string } }> {
    const b = m.body
    if (b.kind !== 'approved' && b.kind !== 'overlap') return m
    const up = this.features.get(m.from.featureId)
    const upClone = up && !up.removed ? up.feature.clone : undefined
    const t = up?.tasks.find((x) => x.id === b.taskId)
    const from = t?.startCommit, to = t?.endCommit
    if (!upClone || from === undefined || to === undefined) return m
    try {
      return { ...m, diff: { command: `git -C "${upClone.sessionCwd}" diff ${from}..${to}`, text: await this.git.diff(upClone.sessionCwd, from, to) } }
    } catch (err) {
      console.error(`Sennit could not read the change of message ${m.id}: ${errorText(err)}`)
      return m
    }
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
    if (kind === 'planning' || kind === 'implementer' || kind === 'fixer') input.fromOthers = this.messages.undelivered(f.id)
    if (kind === 'reviewer' && task) input.fromOthers = this.messages.deliveredTo(f.id, task.id)
    if (kind === 'planning') input.repoWork = await this.repoWork(e)
    if (!task) return input
    input.task = task
    const ordered = [...tasks].sort((a, b) => a.order - b.order)
    input.earlier = ordered.filter((t) => t.order < task.order && (t.status === 'approved' || t.status === 'skipped'))
    if (kind === 'implementer' || kind === 'fixer') {
      const latest = new Map<string, TaskLink>()
      for (const t of ordered) for (const l of t.links ?? []) latest.set(l.upstreamBranch, l)
      if (latest.size > 0) input.links = [...latest.values()]
      const askable = await this.askable(e, tasks, input.fromOthers ?? [])
      if (askable.length > 0) input.askable = askable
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

  /**
   * The live features an implementer may ask for a task, by id: those the feature's tasks depend on, the senders of
   * the messages it is handed, and the live features not done in its repo.
   */
  private async askable(e: Entry, tasks: Task[], handed: StreamMessage[]): Promise<NonNullable<MessageInput['askable']>> {
    const ids = [
      ...tasks.flatMap((t) => t.dependsOn.filter(isExternalRef).map((ref) => parseRef(ref)?.featureId ?? '')),
      ...handed.map((m) => m.from.featureId),
      ...(await this.sameRepoEntries(e)).map((o) => o.feature.id),
    ]
    const out: NonNullable<MessageInput['askable']> = []
    for (const id of new Set(ids)) {
      const o = this.features.get(id)
      if (!o || o === e || o.removed) continue
      out.push({ id, title: o.feature.title, project: this.deps.projects.get(o.feature.projectId)?.name ?? '' })
    }
    return out
  }

  /** The other live features as `title: id`, for an agent that named a feature Sennit doesn't have. */
  private featureList(caller: Entry): string {
    return [...this.features.values()].filter((o) => o !== caller && !o.removed).map((o) => `${o.feature.title}: ${o.feature.id}`).join(', ')
  }

  /** What the other live features in this repo plan (their open tasks' areas) and have changed so far. */
  private async repoWork(e: Entry): Promise<NonNullable<MessageInput['repoWork']>> {
    const near = (await this.sameRepoEntries(e)).sort((a, b) => a.feature.createdAt.localeCompare(b.feature.createdAt))
    const out: NonNullable<MessageInput['repoWork']> = []
    for (const o of near) {
      const open = [...o.tasks].sort((a, b) => a.order - b.order).filter((t) => t.status !== 'approved' && t.status !== 'skipped')
      out.push({ title: o.feature.title, phase: o.feature.phase, areas: open.flatMap((t) => t.areas), changedFiles: await this.ownChangedFiles(o) })
    }
    return out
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
        const who = await this.git.identity(project.gitRoot)
        if (!who.name || !who.email) {
          return this.post(e, { type: 'prepare_failed', error: GIT_IDENTITY_MISSING, reason: 'git_identity_missing' }, { landing: true })
        }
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
            // The merge was aborted, so there is nothing left to resolve in the clone. Upstreams stacked before it stay.
            const stacked = links.filter((l) => l.mode === 'stack').map((l) => l.upstreamBranch)
            const kept = stacked.length === 0 ? ''
              : stacked.length === 1 ? ` ${stacked[0]} is already merged into this branch and stays if you remove this dependency.`
              : ` ${stacked.slice(0, -1).join(', ')} and ${stacked.at(-1)} are already merged into this branch and stay if you remove this dependency.`
            conflict = `Merging ${upClone.branch} conflicts in: ${r.files.join(', ')}. Merge ${upClone.branch} from ${upClone.path} into ${clone.path} yourself, `
              + `resolve the conflicts and Retry, or remove the dependency.${kept}`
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
    this.workTaken += 1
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
      // These change no feature state, so the machine never sees them.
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
      case 'announce': {
        const live = e.feature.live
        if (!live || (live.kind !== 'implementer' && live.kind !== 'fixer') || live.sessionId !== sessionId) return { ok: false, error: NOT_LIVE }
        const body: MessageBody = { kind: 'announce', ...(live.taskId !== undefined ? { taskId: live.taskId } : {}), summary: call.summary }
        const to = recipientsOf(this.world(), e.feature.id, body, [e.feature.id])
        if (to.length === 0) return { ok: true, text: NOTHING_SENT }
        this.send(e, body, [], to)
        return { ok: true, text: `Sent to ${to.length} feature(s).` }
      }
      case 'request_task':
        return this.requestTask(e, sessionId, call)
      case 'report_assessment':
        return this.reportAssessment(e, sessionId, call.report)
      case 'report_review':
        event = { type: 'review_reported', sessionId, result: call.result, issues: call.issues }
        break
    }
    const r = await this.apply(e, event)
    if (event.type === 'tasks_saved' && r.reply?.ok) await this.answerFromRequest(e)
    return r.reply ?? { ok: false, error: 'Sennit could not handle this call: no reply.' }
  }

  /**
   * A feature started from another feature's request has saved its plan: the requester's task now waits on the plan's
   * last task, and the feature forgets the request. With the requester or its task gone, it only forgets it. When the
   * plan already waits on the requester's task, waiting back would deadlock: the request is declined instead.
   * The request is forgotten (saved) before the requester hears, so a failed save leaves it to answer next time.
   */
  private async answerFromRequest(e: Entry): Promise<void> {
    const q = e.feature.fromRequest
    if (!q || (e.feature.phase !== 'plan_review' && e.feature.phase !== 'preparing')) return
    const { fromRequest: _answered, ...rest } = e.feature
    const feature: Feature = { ...rest, updatedAt: this.now() }
    await this.store.save(feature, e.tasks)
    e.feature = feature
    this.deps.broadcast({ type: 'feature.updated', feature: this.view(e) })
    const last = [...e.tasks].sort((a, b) => a.order - b.order).at(-1)
    const from = this.features.get(q.featureId)
    if (!last || !from || from.removed || !from.tasks.some((t) => t.id === q.taskId)) return
    const ref = formatRef(e.feature.id, last.id)
    const waiting = from.tasks.map((t) => (t.id === q.taskId && !t.dependsOn.includes(ref) ? { ...t, dependsOn: [...t.dependsOn, ref] } : t))
    if (checkExternal(this.world(), from.feature.id, waiting, from.tasks).length > 0) {
      const note = `${e.feature.title} depends on this task, so this task can't wait on it.`
      void this.post(from, { type: 'request_answered', requestId: q.requestId, accepted: false, note })
      return
    }
    void this.post(from, { type: 'request_answered', requestId: q.requestId, accepted: true, ref })
  }

  /**
   * The assessor's report: its requests must name task requests in its batch, and its edits must leave a sound plan.
   * Once applied, the batch is done; messages that came in meanwhile get the next assessment.
   */
  private async reportAssessment(e: Entry, sessionId: string, report: AssessmentReport): Promise<ToolResult> {
    const a = e.feature.assessor
    if (!a?.sessionId || a.sessionId !== sessionId) return { ok: false, error: NOT_LIVE }
    const batch = this.messages.get(a.messageIds)
    for (const r of report.requests) {
      if (!batch.some((m) => m.id === r.messageId && m.body.kind === 'task_request')) {
        return { ok: false, error: `Message ${r.messageId} is not a task request in this batch.` }
      }
    }
    const unsized = batch.find((m) => m.body.kind === 'task_request' && !report.requests.some((r) => r.messageId === m.id))
    if (unsized) return { ok: false, error: `Size every task request: message ${unsized.id}.` }
    let edited: { tasks: Task[]; seq: number } | undefined
    if (report.taskEdits.length > 0) {
      const r = this.patched(e, report.taskEdits)
      if (!r.ok) return { ok: false, error: `Sennit could not apply these edits:\n- ${r.errors.join('\n- ')}` }
      edited = { tasks: r.tasks, seq: r.seq }
    }
    const senders = [...new Map(batch.map((m) => [m.from.featureId, { featureId: m.from.featureId, title: m.from.title }])).values()]
    const r = await this.apply(e, { type: 'assessment_reported', sessionId, report, senders, ...edited }, { trail: trailOf(batch) })
    if (r.reply?.ok) {
      this.messages.finish(e.feature.id, a.id)
      if (this.messages.toAssess(e.feature.id).length > 0) this.assessSoon(e.feature.id)
      await this.autoAcceptRequests(e, report.requests.filter((q) => q.size === 'small').map((q) => q.messageId))
    }
    return r.reply ?? { ok: false, error: 'Sennit could not handle this call: no reply.' }
  }

  /** The feature's tasks with `patches` applied, checked as an edit of the plan and against other features. */
  private patched(e: Entry, patches: TaskPatch[]): { ok: true; tasks: Task[]; seq: number } | { ok: false; errors: string[] } {
    const p = patchTasks(e.tasks, patches)
    if (!p.ok) return p
    const r = editTasks(e.tasks, p.edits, { seq: seqOf(e.feature, e.tasks) })
    if (!r.ok) return r
    const errors = checkExternal(this.world(), e.feature.id, r.tasks, e.tasks)
    if (errors.length > 0) return { ok: false, errors }
    return { ok: true, tasks: r.tasks, seq: r.seq }
  }

  /**
   * The person answered an escalation or an apply-calls card. Accepting runs its edits as they stand now: any that no
   * longer fit refuse the answer and the card stays. Task requests and new-feature cards have their own paths.
   */
  private async answerAsk(e: Entry, action: Extract<FeatureAction, { type: 'answer_ask' }>): Promise<void> {
    const ask = e.feature.asks?.find((k) => k.id === action.askId)
    if (!ask) throw new Error(CARD_GONE)
    if (ask.kind === 'task_request') {
      if (action.answer === 'accept') return this.acceptRequest(e, ask, action.task ?? ask.task)
      return this.declineRequest(e, ask, action.note)
    }
    if (ask.kind === 'new_feature') {
      if (action.answer === 'accept') return this.startRequestedFeature(e, ask, action.task ?? ask.task)
      const r = await this.apply(e, { type: 'ask_answered', askId: ask.id, accept: false })
      if (r.error !== undefined) throw new Error(r.error)
      return
    }
    let event: MachineEvent = { type: 'ask_answered', askId: ask.id, accept: false }
    let trail: string[] = []
    if (action.answer === 'accept') {
      let edited: { tasks: Task[]; seq: number } | undefined
      if (ask.edits.length > 0) {
        const r = this.patched(e, ask.edits)
        if (!r.ok) throw new Error(r.errors.join('\n'))
        edited = { tasks: r.tasks, seq: r.seq }
      }
      event = { type: 'ask_answered', askId: ask.id, accept: true, ...edited }
      trail = trailOf(this.messages.get(ask.messageIds))
    }
    const r = await this.apply(e, event, { trail })
    if (r.error !== undefined) throw new Error(r.error)
  }

  /**
   * `request_task`: the live implementer or fixer asks for its own task, the assessor for a waiting task it names. The
   * caller's task records the request; then the target feature gets the message and a card, or, for a project, the
   * caller gets a card offering to start a new feature there.
   */
  private async requestTask(e: Entry, sessionId: string, call: Extract<ToolCall, { tool: 'request_task' }>): Promise<ToolResult> {
    const f = e.feature
    const live = f.live
    let taskId: string
    if (live?.sessionId === sessionId && (live.kind === 'implementer' || live.kind === 'fixer') && live.taskId !== undefined) {
      if (call.forTaskId !== undefined) return { ok: false, error: 'forTaskId is only for assessors.' }
      taskId = live.taskId
    } else if (f.assessor?.sessionId === sessionId) {
      if (call.forTaskId === undefined) return { ok: false, error: 'Name the waiting task that needs it in forTaskId.' }
      taskId = call.forTaskId
    } else {
      return { ok: false, error: NOT_LIVE }
    }
    const requestId = randomUUID()
    const at = this.now()
    if (call.featureId === undefined) {
      const project = this.deps.projects.get(call.projectId ?? '')
      if (!project?.gitRoot) return { ok: false, error: `Sennit has no git project with that id (${this.projectList()}).` }
      const request: PendingRequest = {
        id: requestId, projectId: project.id, targetTitle: `a new feature in ${project.name}`, title: call.task.title, state: 'pending',
      }
      const ask: NewFeatureAsk = {
        id: randomUUID(), at, kind: 'new_feature', requestId, taskId, projectId: project.id, projectName: project.name, task: call.task, why: call.why,
      }
      const r = await this.apply(e, { type: 'task_requested', sessionId, taskId, request, ask })
      return r.reply ?? { ok: false, error: 'Sennit could not handle this call: no reply.' }
    }
    if (call.featureId === f.id) return { ok: false, error: 'Your own feature: add the work to your own task instead.' }
    const target = this.features.get(call.featureId)
    if (!target || target.removed) {
      const live = this.featureList(e)
      return {
        ok: false,
        error: `Sennit has no feature with that id${live ? ` (live features: ${live})` : ''}. If no feature covers this work, call again with projectId (${this.projectList()}).`,
      }
    }
    const request: PendingRequest = {
      id: requestId, projectId: target.feature.projectId, featureId: target.feature.id, targetTitle: target.feature.title, title: call.task.title, state: 'pending',
    }
    const r = await this.apply(e, { type: 'task_requested', sessionId, taskId, request })
    if (r.reply?.ok) this.deliverRequest(e, { id: target.feature.id, title: target.feature.title }, { requestId, taskId, task: call.task, why: call.why })
    return r.reply ?? { ok: false, error: 'Sennit could not handle this call: no reply.' }
  }

  /** The known git projects as `name: id`, for an agent that named no feature. */
  private projectList(): string {
    return this.deps.projects.list().filter((p) => p.gitRoot).map((p) => `${p.name}: ${p.id}`).join(', ')
  }

  /**
   * Sends the `task_request` message from `from` to `target` and posts its card there, with where the task would go.
   * Never waits on the target's queue: this runs inside a job of `from`. A target deleted meanwhile (its removal may
   * have looked at `from` before the request was saved) declines the request, so the task never waits forever.
   */
  private deliverRequest(from: Entry, target: { id: string; title: string }, o: { requestId: string; taskId: string; task: ProposedTask; why: string }): void {
    const t = this.features.get(target.id)
    const wt = this.world().get(target.id)
    const body: MessageBody = { kind: 'task_request', requestId: o.requestId, fromTaskId: o.taskId, task: o.task, why: o.why }
    const m = t && !t.removed && wt
      ? this.send(from, body, [], [{ featureId: target.id, assess: assessFor(wt, 'task_request', trailWith([], from.feature.id)) }])
      : undefined
    if (!t || !m) {
      void this.post(from, { type: 'request_answered', requestId: o.requestId, accepted: false, note: `${target.title} was deleted.` })
      return
    }
    const requester = { featureId: from.feature.id, taskId: o.taskId, title: from.feature.title }
    const placed = t.feature.phase === 'requirements' || t.feature.phase === 'planning' ? undefined : this.placeRequest(t, requester, o.task)
    const ask: TaskRequestAsk = {
      id: randomUUID(), at: this.now(), kind: 'task_request', messageId: m.id, requestId: o.requestId, from: requester, task: o.task, why: o.why,
      ...(placed?.ok ? { placement: { position: placed.position, ...(placed.reason !== undefined ? { reason: placed.reason } : {}) } } : {}),
    }
    void this.post(t, { type: 'request_received', ask })
  }

  /**
   * Where the requested task would go in `target`'s list as it is now: built as a fresh task (it gets `requestedBy`)
   * and placed so it deadlocks nothing. The requester's task is shown already waiting on it (its future ref), so a
   * deadlock through the requester is found; the requester's own entry is left alone.
   */
  private placeRequest(target: Entry, requester: { featureId: string; taskId: string; title: string }, raw: unknown):
    { ok: true; tasks: Task[]; seq: number; ref: string; position: number; reason?: string } | { ok: false; error: string } {
    const task = proposedTask(raw)
    if ('error' in task) return { ok: false, error: task.error }
    const ordered = [...target.tasks].sort((a, b) => a.order - b.order)
    const built = editTasks(target.tasks, [...ordered, task], { seq: seqOf(target.feature, target.tasks) })
    if (!built.ok) return { ok: false, error: built.errors.join('\n') }
    const fresh: Task = { ...built.tasks.at(-1)!, requestedBy: requester }
    const ref = formatRef(target.feature.id, fresh.id)
    const world = this.world()
    const w = world.get(requester.featureId)
    if (w) {
      world.set(requester.featureId, {
        ...w, tasks: w.tasks.map((t) => (t.id === requester.taskId && !t.dependsOn.includes(ref) ? { ...t, dependsOn: [...t.dependsOn, ref] } : t)),
      })
    }
    const placed = placeRequested(world, target.feature.id, target.tasks, fresh, requester.title)
    if ('error' in placed) return { ok: false, error: placed.error }
    return { ok: true, tasks: placed.tasks, seq: built.seq, ref, position: placed.position, ...(placed.reason !== undefined ? { reason: placed.reason } : {}) }
  }

  /**
   * Adds the requested task to this feature, placed afresh where it deadlocks nothing, and tells the requester the ref
   * it now waits on. Refused (throws, the card stays) before this feature has a saved plan, when the requester is gone,
   * or when the task can't be placed.
   */
  private async acceptRequest(e: Entry, ask: TaskRequestAsk, raw: unknown): Promise<void> {
    const f = e.feature
    if (f.phase === 'requirements' || f.phase === 'planning') throw new Error(`${f.title} has no saved plan yet. Accept once its plan is saved.`)
    const from = this.features.get(ask.from.featureId)
    if (!from || from.removed) throw new Error('The feature that asked for this task is gone. Decline it.')
    const placed = this.placeRequest(e, { featureId: from.feature.id, taskId: ask.from.taskId, title: from.feature.title }, raw)
    if (!placed.ok) throw new Error(placed.error)
    const trail = trailOf(this.messages.get([ask.messageId]))
    const r = await this.apply(e, { type: 'ask_answered', askId: ask.id, accept: true, tasks: placed.tasks, seq: placed.seq }, { trail })
    if (r.error !== undefined) throw new Error(r.error)
    void this.post(from, { type: 'request_answered', requestId: ask.requestId, accepted: true, ref: placed.ref })
  }

  private async declineRequest(e: Entry, ask: TaskRequestAsk, note: string | undefined): Promise<void> {
    const text = note?.trim() ?? ''
    if (!text) throw new Error('Say why, so the other feature knows.')
    const r = await this.apply(e, { type: 'ask_answered', askId: ask.id, accept: false })
    if (r.error !== undefined) throw new Error(r.error)
    const from = this.features.get(ask.from.featureId)
    if (from) void this.post(from, { type: 'request_answered', requestId: ask.requestId, accepted: false, note: text })
  }

  /**
   * Starts a new feature in the named project with the request as its starting text: that is its whole purpose, so it
   * gets no request message or card. It remembers the request, and once its plan is saved the requester's task waits
   * on the plan's last task. The requester's request now names that feature, so deleting it declines the request.
   */
  private async startRequestedFeature(e: Entry, ask: NewFeatureAsk, raw: unknown): Promise<void> {
    const task = proposedTask(raw)
    if ('error' in task) throw new Error(task.error)
    const startText = `${e.feature.title} asked for this work: ${ask.why}\n\nProposed task: ${task.title}\nNow: ${task.now}\nWant: ${task.want}\nDone when: ${task.doneWhen}`
    const fromRequest = { requestId: ask.requestId, featureId: e.feature.id, taskId: ask.taskId, title: e.feature.title }
    const created = await this.create(ask.projectId, task.title, startText, { fromRequest })
    const r = await this.apply(e, { type: 'ask_answered', askId: ask.id, accept: true })
    if (r.error !== undefined) throw new Error(r.error)
    const linked = await this.apply(e, { type: 'request_target_created', requestId: ask.requestId, featureId: created.id })
    if (linked.error !== undefined) throw new Error(linked.error)
    // A new feature deleted before its id was recorded here declines the request, like any deleted target.
    const nf = this.features.get(created.id)
    if (!nf || nf.removed) void this.post(e, { type: 'request_answered', requestId: ask.requestId, accepted: false, note: `${created.title} was deleted.` })
  }

  /**
   * A feature is gone: requests pending on it are declined (their tasks don't wait forever), and the cards it put on
   * other features are withdrawn, with their messages: no session or assessor is handed them any more.
   */
  private releaseRequests(removed: Entry): void {
    const id = removed.feature.id
    for (const featureId of this.messages.retireRequestsFrom(id, this.now())) {
      const o = this.features.get(featureId)
      if (o && !o.removed) this.deps.broadcast({ type: 'feature.updated', feature: this.view(o) })
    }
    for (const o of this.features.values()) {
      if (o.removed || o === removed) continue
      for (const t of o.tasks) {
        for (const q of t.requested ?? []) {
          if (q.state === 'pending' && q.featureId === id) {
            void this.post(o, { type: 'request_answered', requestId: q.id, accepted: false, note: `${removed.feature.title} was deleted.` })
          }
        }
      }
      const askIds = (o.feature.asks ?? []).filter((k) => k.kind === 'task_request' && k.from.featureId === id).map((k) => k.id)
      if (askIds.length > 0) void this.post(o, { type: 'asks_withdrawn', askIds })
    }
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
    const changedFiles = await this.ownChangedFiles(o)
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
      await this.git.excludeLocal(clone.path, paths, clone.sessionCwd)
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
      landing: landingNotes(e.tasks), inbound: this.messages.undelivered(e.feature.id),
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
    for (const id of f.assessorSessionIds ?? []) ids.add(id)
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
