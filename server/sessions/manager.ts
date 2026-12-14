import { randomUUID } from 'node:crypto'
import type {
  ClaudeState, DecisionAnswer, Draft, EventEnvelope, NewSessionRequest, NormalizedEvent, PermissionMode, SendMode, ServerEvent, SessionSettingsChange,
  SessionSummary, Settings, TaskOutput,
} from '../../shared/types.ts'
import { actionSummary } from '../../shared/tools.ts'
import { PERMISSION_MODES } from '../../shared/types.ts'
import { startClaude, StartupRefused } from '../claude/connection.ts'
import type { ClaudeConnection, ToolHost } from '../claude/connection.ts'
import { rulesFor } from '../gates/builtin.ts'
import { evaluateGate } from '../gates/engine.ts'
import { currentBranch } from '../store/projects.ts'
import type { Db } from '../db/db.ts'
import type { ProjectStore } from '../store/projects.ts'
import { SessionLog } from '../store/session-log.ts'
import type { SessionMeta } from '../store/session-log.ts'
import { settingsWriter } from '../store/settings.ts'
import { repairCrash } from './crash-repair.ts'
import { InboxGone } from './inbox.ts'
import type { Inbox } from './inbox.ts'
import { DraftThrottle } from './draft-throttle.ts'
import { deriveState } from './state.ts'

/** There is no Claude process for this session (asleep, or never started). */
export class NotRunning extends Error {
  constructor() {
    super('Claude is not running for this session')
  }
}

type SettingName = 'model' | 'effort' | 'permissionMode'

const SETTING_WORDS: Record<SettingName, string> = { model: 'model', effort: 'effort', permissionMode: 'permission mode' }

/** Claude refused a change to one setting. Settings applied before it in the same change stay applied. */
export class SettingsRefused extends Error {
  readonly setting: SettingName
  constructor(setting: SettingName, reason: string) {
    super(`Claude refused the ${SETTING_WORDS[setting]} change: ${reason}`)
    this.setting = setting
  }
}

export type ClaudeCommand = { command: string; prefixArgs?: string[]; env?: Record<string, string> }

/** What a workflow session needs on every launch: its brief, the tools it may use unasked, and the Sennit tools it hosts. */
export type WorkflowLaunch = { briefFile: string; allowedTools: string[]; tools: ToolHost }

export type SessionManagerDeps = {
  home: string
  db: Db
  projects: ProjectStore
  settings(): Settings
  /** Write the current settings through the one settings write queue. Default: a queue of the manager's own. */
  saveSettings?(): Promise<void>
  saveCache(c: Settings['cache']): Promise<void>
  /**
   * How to run `claude` for the session `meta` describes. In production this wraps `resolveClaude(settings().claudePath)`
   * and throws its error text; tests choose a scenario by the session.
   */
  claudeCommand(meta: SessionMeta): Promise<ClaudeCommand>
  inbox: Inbox
  broadcast(e: ServerEvent): void
  start?: typeof startClaude
  /** The git branch of a session folder. Default: `currentBranch`. */
  branchOf?(dir: string): Promise<string | undefined>
  /** The launch for a workflow session (called on every start and wake); undefined when its feature is gone. */
  workflowLaunch?(meta: SessionMeta): WorkflowLaunch | undefined
  /** The Sennit tools and extra folders a plain (non-workflow) session launches with. */
  plainLaunch?(meta: SessionMeta): { tools: ToolHost; addDirs: string[]; allowedTools?: string[] }
  /** Write into a crashed session's log what a clean exit would have. Default: `repairCrash`. */
  repairCrash?(log: SessionLog): Promise<boolean>
}

const MINUTE_MS = 60_000
const TITLE_CHARS = 60
const SEND_MODES: SendMode[] = ['next', 'now', 'later']

type Queued = { id: string; text: string; mode: SendMode }

/** The settings a Claude process has. */
type LiveSettings = { model: string; effort?: string; permissionMode: PermissionMode }

const isPermissionMode = (mode: string): mode is PermissionMode => (PERMISSION_MODES as string[]).includes(mode)

type Session = {
  readonly id: string
  readonly log: SessionLog
  /** The live Claude process, if any (also while it is being stopped). */
  conn?: ClaudeConnection
  /** A connection Sennit asked to stop (sleep, shutdown, delete): its exit is not an error. */
  stopping?: ClaudeConnection
  /** The one start in flight; settles after `conn` is set (or the start failed). */
  starting?: Promise<void>
  /** Messages logged but not yet written to Claude, in order. */
  queue: Queued[]
  /** Ids of messages written to the current Claude that it has not reported started (or finished) yet. */
  unstarted: Set<string>
  claudeState?: ClaudeState
  /** Top-level tool calls awaiting their result, by id, in call order (Claude may run several at once). */
  toolsInFlight: Map<string, { tool: string; summary: string }>
  /** The git branch of the session folder, as last read. */
  branch?: string
  liveTasks: { id: string; ambient: boolean }[]
  /** A turn finished since the session was last viewed (kept in meta, so it survives sleep and restart). */
  unread: boolean
  /** Claude refused to start or stopped unexpectedly. Cleared by the next send or a successful start. */
  error?: string
  /** This session's event log could not be written. Cleared by the next send. */
  logError?: string
  /** The raw debug log failed and a warning was shown. */
  rawWarned: boolean
  interrupted: boolean
  /** Last activity (send or Claude event), for sleeping idle sessions. */
  lastActive: number
  /** Seq given to events that could not be written to the log. */
  unloggedSeq: number
  /** The last summary broadcast, to skip unchanged ones. */
  published?: string
  /** meta.json writes, one at a time. */
  metaWrite: Promise<void>
  /** Settings changes, one at a time, so each sees the one before. */
  settingsChain: Promise<unknown>
  /** A set_permission_mode request is out: a mode report meanwhile is not Claude's own switch. */
  modeInFlight: boolean
  /**
   * What the current (or starting) Claude has: the flags it launched with, then each change it accepted or reported.
   * Where meta differs, Claude has not been told the saved setting yet.
   */
  live: LiveSettings
  removed: boolean
  /** The reply text Claude is writing, throttled on its way to the tabs (never logged). */
  draft: DraftThrottle
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

function titleFrom(prompt: string | undefined): string {
  const first = (prompt ?? '').trim().split(/\r?\n/, 1)[0].trim()
  return first ? Array.from(first).slice(0, TITLE_CHARS).join('') : 'New session'
}

function startError(err: unknown): string {
  if (!(err instanceof StartupRefused)) return message(err)
  const detail = err.detail.trim()
  if (err.reason === 'exited') {
    // The message ends with the tail's last line: give one line, then the whole tail once.
    if (!detail) return err.message
    const last = detail.split('\n').pop() ?? ''
    const base = err.message.endsWith(`: ${last}`) ? err.message.slice(0, -(last.length + 2)) : err.message
    return `${base}: ${detail}`
  }
  return detail && !err.message.includes(detail) ? `${err.message} (${detail})` : err.message
}

/** Owns every session: records, Claude processes, message queues, event logs, sleep and resume. */
export class SessionManager {
  private readonly deps: SessionManagerDeps
  private readonly start: typeof startClaude
  private readonly repairCrash: (log: SessionLog) => Promise<boolean>
  private readonly saveSettings: () => Promise<void>
  private readonly sessions = new Map<string, Session>()
  private closing = false
  private stopped: Promise<void> | undefined

  constructor(deps: SessionManagerDeps) {
    this.deps = deps
    this.start = deps.start ?? startClaude
    this.repairCrash = deps.repairCrash ?? repairCrash
    this.saveSettings = deps.saveSettings ?? settingsWriter(deps.db, deps.settings)
  }

  /**
   * Read every stored session. All come back asleep; one that was mid-turn at shutdown is marked interrupted.
   * A session Sennit crashed out of is repaired first, before any client can see it, so nothing is broadcast.
   */
  async load(): Promise<void> {
    for (const id of SessionLog.listIds(this.deps.db)) {
      if (this.sessions.has(id)) continue
      let log: SessionLog
      try {
        log = await SessionLog.open(this.deps.db, this.deps.home, id, { onError: (err, source) => this.onLogError(id, err, source) })
      } catch (err) {
        console.warn(`Sennit skipped session ${id}: ${message(err)}`)
        continue
      }
      try {
        await this.repairCrash(log)
      } catch (err) {
        console.warn(`Sennit could not repair session ${id} after a crash: ${message(err)}`) // its log opened: still show it
      }
      const s = this.track(log)
      s.interrupted = log.meta.wasWorking === true
      s.unread = log.meta.unread === true
    }
  }

  list(): SessionSummary[] {
    return [...this.sessions.values()].map((s) => this.summary(s)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  get(id: string): SessionSummary | undefined {
    const s = this.sessions.get(id)
    return s && this.summary(s)
  }

  /** The reply text each session is writing now, for a tab that connects mid-reply. */
  drafts(): Record<string, Draft> {
    const out: Record<string, Draft> = {}
    for (const s of this.sessions.values()) if (s.draft.current) out[s.id] = s.draft.current
    return out
  }

  events(id: string): Promise<EventEnvelope[]> {
    return this.must(id).log.readAll()
  }

  async create(req: NewSessionRequest): Promise<SessionSummary> {
    this.assertOpen()
    if (!this.deps.projects.get(req.projectId)) throw new Error(`Unknown project: ${req.projectId}`)
    if (typeof req.cwd !== 'string' || !req.cwd) throw new Error('A session needs a working folder')
    if (typeof req.model !== 'string' || !req.model) throw new Error('A session needs a model')
    if (!PERMISSION_MODES.includes(req.permissionMode)) throw new Error(`Unknown permission mode: ${String(req.permissionMode)}`)
    const effort = req.effort ? { effort: req.effort } : {}

    // A workflow session is Sennit's own: it must not change the project's defaults for the person's sessions.
    if (!req.workflow) {
      const settings = this.deps.settings()
      settings.defaults[req.projectId] = { model: req.model, ...effort, permissionMode: req.permissionMode }
      await this.saveSettings()
      this.deps.broadcast({ type: 'settings', settings: this.deps.settings() })
    }

    const now = new Date().toISOString()
    const meta: SessionMeta = {
      id: randomUUID(), projectId: req.projectId, title: (req.workflow && req.title) || titleFrom(req.prompt), cwd: req.cwd, model: req.model, ...effort,
      permissionMode: req.permissionMode, createdAt: now, lastActiveAt: now, ...(req.workflow ? { workflow: req.workflow } : {}),
    }
    const log = await SessionLog.create(this.deps.db, this.deps.home, meta, { onError: (err, source) => this.onLogError(meta.id, err, source) })
    if (this.closing) {
      await log.delete()
      this.assertOpen()
    }
    const s = this.track(log)
    this.wake(s)
    this.publish(s)
    if (req.prompt?.trim()) this.send(s.id, req.prompt, 'next')
    return this.summary(s)
  }

  /**
   * Change this session's model, effort and permission mode, in that order, after any change still in flight. A running
   * Claude is told each one; the session saves it once Claude accepts it (at once when asleep, crashed or starting: the
   * next launch, or the one under way, picks it up; also when Claude goes away before answering). The project's defaults
   * are left alone. Rejects with SettingsRefused when Claude refuses one; the ones before it stay applied.
   */
  async changeSettings(id: string, change: SessionSettingsChange): Promise<SessionSummary> {
    this.assertOpen()
    const s = this.must(id)
    if (typeof change !== 'object' || change === null) throw new Error('Nothing to change')
    const { model, effort, permissionMode } = change
    if (model !== undefined && (typeof model !== 'string' || !model)) throw new Error('A session needs a model')
    if (effort !== undefined && effort !== null && (typeof effort !== 'string' || !effort)) throw new Error(`Unknown effort: ${String(effort)}`)
    if (permissionMode !== undefined && !PERMISSION_MODES.includes(permissionMode)) throw new Error(`Unknown permission mode: ${String(permissionMode)}`)
    s.lastActive = Date.now()
    return this.afterSettings(s, () => this.applySettings(s, { model, effort, permissionMode }))
  }

  /** Log the message now; write it to Claude now if it is running, else queue it and wake the session. */
  send(id: string, text: string, mode: SendMode): string {
    this.assertOpen()
    const s = this.must(id)
    if (typeof text !== 'string' || !text.trim()) throw new Error('Nothing to send')
    if (!SEND_MODES.includes(mode)) throw new Error(`Unknown send mode: ${String(mode)}`)
    const messageId = randomUUID()
    s.error = undefined
    s.logError = undefined
    s.lastActive = Date.now()
    const patch: Partial<SessionMeta> = { lastActiveAt: new Date(s.lastActive).toISOString() }
    if (s.interrupted) {
      s.interrupted = false
      patch.wasWorking = false
    }
    if (s.unread) {
      s.unread = false
      patch.unread = false
    }
    this.save(s, patch)
    this.record(s, { type: 'user.message', id: messageId, text, mode })
    const m: Queued = { id: messageId, text, mode }
    if (!this.deliver(s, m)) {
      s.queue.push(m)
      this.wake(s)
    }
    this.publish(s)
    return messageId
  }

  async cancelMessage(id: string, messageId: string): Promise<void> {
    const s = this.must(id)
    const i = s.queue.findIndex((m) => m.id === messageId)
    if (i >= 0) {
      s.queue.splice(i, 1)
      this.record(s, { type: 'user.queue', id: messageId, queue: 'cancelled' })
      return
    }
    if (!s.conn) throw new Error('That message is no longer waiting to be sent')
    await s.conn.cancelMessage(messageId)
  }

  /** Stop the turn under way. With stopTasks, also every live background task, watchers included; their errors are ignored. */
  async interrupt(id: string, opts: { stopTasks?: boolean } = {}): Promise<void> {
    const s = this.must(id)
    const conn = s.conn
    if (!conn || s.stopping === conn) return
    try {
      await conn.interrupt()
    } finally {
      // Even when the interrupt failed, the user's Stop still reaches every task.
      if (opts.stopTasks) await Promise.all(s.liveTasks.map((t) => conn.stopTask(t.id).catch(() => {})))
    }
  }

  async stopTask(id: string, taskId: string): Promise<void> {
    const s = this.must(id)
    if (!s.conn || s.stopping === s.conn) throw new NotRunning()
    await s.conn.stopTask(taskId)
  }

  async taskOutput(id: string, taskId: string): Promise<TaskOutput> {
    const s = this.must(id)
    if (!s.conn || s.stopping === s.conn) throw new NotRunning()
    return s.conn.taskOutput(taskId)
  }

  /** Hide the finished tasks from the tray. Only Sennit's log knows; Claude is not told. */
  clearFinishedTasks(id: string): void {
    const s = this.must(id)
    this.record(s, { type: 'tasks.cleared', live: s.liveTasks.map((t) => t.id) })
  }

  markViewed(id: string): void {
    const s = this.must(id)
    if (s.unread) {
      s.unread = false
      this.save(s, { unread: false })
    }
    this.publish(s)
  }

  async rename(id: string, title: string): Promise<void> {
    const s = this.must(id)
    const t = typeof title === 'string' ? title.trim() : ''
    if (!t) throw new Error('A title cannot be empty')
    const write = this.persist(s, { title: t })
    this.publish(s)
    await write
  }

  /** Stop Claude, withdraw the session's decisions, delete Sennit's log (not Claude's transcript). */
  async remove(id: string): Promise<void> {
    const s = this.must(id)
    s.removed = true
    s.draft.clear() // nothing is sent: the tabs drop the draft with the session
    this.sessions.delete(id)
    if (s.starting) await s.starting
    const conn = s.conn
    if (conn) {
      s.stopping = conn
      await conn.stop()
    }
    for (const d of this.deps.inbox.list()) {
      if (d.sessionId !== id) continue
      this.deps.inbox.close(d.id)
      this.deps.broadcast({ type: 'decision.closed', id: d.id })
    }
    await s.metaWrite
    await s.log.delete()
    this.deps.broadcast({ type: 'session.removed', sessionId: id })
  }

  /** Put to sleep every live session that has been idle, with nothing pending, for `sleepAfterMinutes`. */
  async tick(now: number): Promise<void> {
    if (this.closing) return
    const idleMs = this.deps.settings().sleepAfterMinutes * MINUTE_MS
    const stops: Promise<void>[] = []
    for (const s of this.sessions.values()) {
      const conn = s.conn
      if (!conn || s.stopping === conn || s.starting || s.queue.length > 0) continue
      // No state event yet means Claude has not started a turn: idle.
      if ((s.claudeState ?? 'idle') !== 'idle' || s.liveTasks.length > 0 || this.deps.inbox.countFor(s.id) > 0) continue
      if (now - s.lastActive < idleMs) continue
      s.stopping = conn
      stops.push(conn.stop())
    }
    await Promise.all(stops)
  }

  /** Sessions a quit would interrupt: working, waiting on you, starting, or holding messages not yet sent. */
  workingCount(): number {
    let n = 0
    for (const s of this.sessions.values()) if (this.isBusy(s)) n++
    return n
  }

  /** Stop every Claude (including ones still starting), remembering which were mid-turn. Idempotent. */
  shutdown(): Promise<void> {
    this.closing = true
    this.stopped ??= Promise.all([...this.sessions.values()].map((s) => this.stopForShutdown(s))).then(() => {})
    return this.stopped
  }

  // --- internals ---

  /**
   * Messages still queued here are not re-sent after a restart (that could surprise the user hours later): they are
   * logged as cancelled, so the conversation shows them as not sent, and the session is marked interrupted. So are
   * messages Claude had but never started.
   */
  private async stopForShutdown(s: Session): Promise<void> {
    const busy = this.isBusy(s)
    if (s.starting) await s.starting
    for (const m of s.queue.splice(0)) this.record(s, { type: 'user.queue', id: m.id, queue: 'cancelled' })
    if (busy) this.save(s, { wasWorking: true })
    const conn = s.conn
    if (conn) {
      s.stopping = conn
      await conn.stop()
    }
    this.cancelUnstarted(s) // normally done as Claude exits; this catches any left
    await s.metaWrite
    await s.log.close().catch(() => {}) // a failed flush was already reported through onError
  }

  /** Working, waiting on a decision, starting, or holding messages not yet written to Claude. */
  private isBusy(s: Session): boolean {
    if (s.starting || s.queue.length > 0) return true
    if (!s.conn) return false
    return s.claudeState === 'running' || s.claudeState === 'requires_action' || this.deps.inbox.countFor(s.id) > 0
  }

  private assertOpen(): void {
    if (this.closing) throw new Error('Sennit is shutting down')
  }

  private must(id: string): Session {
    const s = this.sessions.get(id)
    if (!s) throw new Error(`Unknown session: ${id}`)
    return s
  }

  private track(log: SessionLog): Session {
    const s: Session = {
      id: log.meta.id, log, queue: [], unstarted: new Set(), toolsInFlight: new Map(), liveTasks: [], unread: false, rawWarned: false, interrupted: false,
      lastActive: Date.parse(log.meta.lastActiveAt) || Date.now(), unloggedSeq: 0, metaWrite: Promise.resolve(), removed: false,
      settingsChain: Promise.resolve(), modeInFlight: false,
      live: { model: log.meta.model, effort: log.meta.effort, permissionMode: log.meta.permissionMode },
      draft: new DraftThrottle((draft) => {
        if (!s.removed) this.deps.broadcast({ type: 'session.draft', sessionId: s.id, draft })
      }),
    }
    this.sessions.set(s.id, s)
    return s
  }

  private summary(s: Session): SessionSummary {
    const { lastClaudeState: _l, wasWorking: _w, unread: _u, error: _e, interruptedByShutdown: _i, ...meta } = s.log.meta
    const openDecisions = this.deps.inbox.countFor(s.id)
    const error = s.error ?? s.logError
    const summary: SessionSummary = {
      ...meta,
      state: deriveState({
        hasProcess: s.conn !== undefined, starting: s.starting !== undefined, error, claudeState: s.claudeState, openDecisions, unread: s.unread,
      }),
      openDecisions,
      liveTasks: s.liveTasks,
    }
    if (s.interrupted) summary.interruptedByShutdown = true
    if (s.branch) summary.branch = s.branch
    if (s.claudeState === 'running') {
      const latest = [...s.toolsInFlight.values()].pop()
      summary.activity = latest ? { kind: 'tool', tool: latest.tool, summary: latest.summary } : { kind: 'thinking' }
    }
    if (error) summary.error = error
    return summary
  }

  /** Broadcast the session's summary if it changed. */
  private publish(s: Session): void {
    if (s.removed) return
    const summary = this.summary(s)
    const key = JSON.stringify(summary)
    if (key === s.published) return
    s.published = key
    this.deps.broadcast({ type: 'session.updated', session: summary })
  }

  /** Append to the log and broadcast. A log that can't be written is reported, and the event still reaches the tabs. */
  private record(s: Session, event: NormalizedEvent): void {
    let envelope: EventEnvelope
    try {
      envelope = s.log.append(event)
    } catch (err) {
      this.logFailed(s, err)
      s.unloggedSeq = Math.max(s.log.lastSeq, s.unloggedSeq) + 1
      envelope = { seq: s.unloggedSeq, at: new Date().toISOString(), event }
    }
    this.deps.broadcast({ type: 'session.event', sessionId: s.id, envelope })
  }

  /** Event-log failures are session errors. The raw log is for debugging only: warn once in the conversation. */
  private onLogError(id: string, err: Error, source: 'events' | 'raw'): void {
    const s = this.sessions.get(id)
    if (!s) return
    if (source !== 'raw') return this.logFailed(s, err)
    if (s.rawWarned) return
    s.rawWarned = true
    this.record(s, { type: 'notice', level: 'warning', text: `Sennit could not write this session's debug log: ${message(err)}` })
  }

  private logFailed(s: Session, err: unknown): void {
    s.logError = `Sennit could not write this session's log: ${message(err)}`
    this.publish(s)
  }

  /** Update meta now and write it after any earlier write. Rejects if the write fails (also reported as a log error). */
  private persist(s: Session, patch: Partial<SessionMeta>): Promise<void> {
    if (s.removed) return Promise.resolve()
    s.log.meta = { ...s.log.meta, ...patch }
    const write = s.metaWrite.then(() => s.log.saveMeta({}))
    s.metaWrite = write.catch((err) => this.logFailed(s, err))
    return write
  }

  private save(s: Session, patch: Partial<SessionMeta>): void {
    this.persist(s, patch).catch(() => {}) // reported through logFailed
  }

  /** Write a message straight to a running Claude. False when it must be queued instead. */
  private deliver(s: Session, m: Queued): boolean {
    const conn = s.conn
    if (!conn || s.starting || s.stopping === conn || s.queue.length > 0) return false
    try {
      conn.send(m.id, m.text, m.mode)
      s.unstarted.add(m.id)
      return true
    } catch {
      return false // Claude just exited; its exit handler reports why
    }
  }

  /**
   * Claude is gone: a message it had but never started will not run (R11 extension). Log it as cancelled, as for
   * messages Sennit still holds at shutdown, so its chip does not stay queued forever.
   */
  private cancelUnstarted(s: Session): void {
    for (const id of s.unstarted) this.record(s, { type: 'user.queue', id, queue: 'cancelled' })
    s.unstarted.clear()
  }

  /** Start Claude unless a start is already in flight. Queued messages are written once it is ready. */
  private wake(s: Session): void {
    if (s.starting || s.removed || this.closing) return
    s.starting = this.launch(s)
  }

  private async launch(s: Session): Promise<void> {
    let conn: ClaudeConnection
    /**
     * This launch's Claude, once the session holds it; undefined while it starts; null once it failed to start.
     * A draft is shown only while this Claude starts or is the session's own, so one that exited or was replaced can't
     * leave a draft nobody clears. While it starts, the session's Claude is unset (the launch waits for the last one to
     * exit), so any report then is this Claude's.
     */
    let mine: ClaudeConnection | null | undefined
    const current = () => mine === undefined || (mine !== null && s.conn === mine)
    try {
      if (s.conn) await s.conn.exited // a process on its way out (sleeping, or just crashed): let it finish first
      const meta = s.log.meta
      s.live = { model: meta.model, effort: meta.effort, permissionMode: meta.permissionMode }
      const cmd = await this.deps.claudeCommand(meta)
      if (s.removed || this.closing) throw new Error('Sennit is shutting down')
      const wf = meta.workflow
      const wfLaunch = wf ? this.deps.workflowLaunch?.(meta) : undefined
      const plain = wf ? undefined : this.deps.plainLaunch?.(meta)
      if (wf && !wfLaunch) throw new Error("Sennit can't run this workflow session: its feature is gone.")
      conn = await this.start({
        command: cmd.command, prefixArgs: cmd.prefixArgs, cwd: meta.cwd, model: meta.model, effort: meta.effort,
        permissionMode: meta.permissionMode, resumeId: meta.claudeSessionId || undefined, baseEnv: { ...process.env, ...cmd.env },
        // Read at each launch, so a session started or woken after a change picks it up.
        thinkingSummaries: this.deps.settings().launch.thinkingSummaries,
        promptSuggestions: this.deps.settings().launch.promptSuggestions,
        ...(wfLaunch ? { briefFile: wfLaunch.briefFile, allowedTools: wfLaunch.allowedTools } : {}),
        ...(plain ? { addDirs: plain.addDirs, ...(plain.allowedTools?.length ? { allowedTools: plain.allowedTools } : {}) } : {}),
      }, {
        // Read on every callback, so gate changes apply to running sessions.
        gate: (call) => {
          const { gates } = this.deps.settings()
          return evaluateGate(call, rulesFor(gates.personal, gates.projects[meta.projectId] ?? [], wf?.role))
        },
        onEvent: (e) => this.onEvent(s, e),
        onRaw: (dir, frame) => s.log.raw(dir, frame),
        onDraft: (d) => {
          if (!current()) return
          if (d) s.draft.update(d)
          else s.draft.clear()
        },
        sessionId: s.id,
        ...(wfLaunch ? { tools: wfLaunch.tools } : plain ? { tools: plain.tools } : {}),
      })
    } catch (err) {
      mine = null
      s.starting = undefined
      if (!s.removed && !this.closing) s.error = startError(err)
      this.publish(s)
      return
    }
    s.starting = undefined
    s.conn = mine = conn
    s.error = undefined
    s.lastActive = Date.now()
    void conn.exited.then((exit) => this.onExit(s, conn, exit))
    if (!s.removed && !this.closing) { // otherwise remove/shutdown stops it next
      this.sendChangedSinceLaunch(s, conn)
      this.flush(s)
    }
    this.publish(s)
    void this.refreshBranch(s)
  }

  /** Read the folder's branch; publish if it changed. A failed read leaves no branch, quietly. */
  private async refreshBranch(s: Session): Promise<void> {
    let branch: string | undefined
    try {
      branch = await (this.deps.branchOf ?? currentBranch)(s.log.meta.cwd)
    } catch {
      branch = undefined
    }
    if (s.removed || branch === s.branch) return
    s.branch = branch
    this.publish(s)
  }

  /** Run `task` after every earlier settings change of this session. A failed one does not stop the next. */
  private afterSettings<T>(s: Session, task: () => Promise<T>): Promise<T> {
    const run = s.settingsChain.then(task)
    s.settingsChain = run.catch(() => {})
    return run
  }

  /** The Claude to tell a change to; none when asleep, crashed, stopping or starting (the launch reads meta). */
  private liveConn(s: Session): ClaudeConnection | undefined {
    const conn = s.conn
    return conn && s.stopping !== conn && !s.starting ? conn : undefined
  }

  private async applySettings(s: Session, change: SessionSettingsChange): Promise<SessionSummary> {
    try {
      const { model, effort, permissionMode } = change
      if (model !== undefined && model !== s.log.meta.model) await this.applyModel(s, model)
      if (effort !== undefined && effort !== (s.log.meta.effort ?? null)) {
        const conn = this.liveConn(s)
        if (conn) await this.sendSetting(s, conn, { effort })
        this.save(s, { effort: effort ?? undefined })
        this.record(s, { type: 'settings.changed', by: 'you', setting: 'effort', value: effort })
      }
      if (permissionMode !== undefined && permissionMode !== s.log.meta.permissionMode) {
        const conn = this.liveConn(s)
        if (conn) await this.sendSetting(s, conn, { permissionMode })
        this.save(s, { permissionMode })
        this.record(s, { type: 'settings.changed', by: 'you', setting: 'permissionMode', value: permissionMode })
      }
    } finally {
      this.publish(s)
    }
    return this.summary(s)
  }

  /**
   * Meta keeps the alias chosen, never Claude's resolved id. When Claude's list gives the new model's effort levels and
   * they lack the session's effort, effort goes back to the model's default; unknown levels keep it.
   */
  private async applyModel(s: Session, model: string): Promise<void> {
    const conn = this.liveConn(s)
    if (conn) await this.sendSetting(s, conn, { model })
    const effort = s.log.meta.effort
    const levels = this.deps.settings().cache.models?.find((m) => m.value === model)?.supportedEffortLevels
    const reset = effort !== undefined && levels !== undefined && !levels.includes(effort)
    let refused: unknown
    if (reset && conn) await this.sendSetting(s, conn, { effort: null }).catch((err: unknown) => { refused = err })
    const effortReset = reset && refused === undefined
    this.save(s, effortReset ? { model, effort: undefined } : { model })
    this.record(s, { type: 'settings.changed', by: 'you', setting: 'model', value: model, ...(effortReset ? { effortReset: true as const } : {}) })
    if (refused !== undefined) throw refused
  }

  /**
   * Tell a running Claude one setting and note that it has it. A refusal is a SettingsRefused naming the setting. A
   * Claude that went away meanwhile (exited, or being stopped) refused nothing: this resolves, and the caller saves the
   * change as for an asleep session, for the next launch to read.
   */
  private async sendSetting(
    s: Session, conn: ClaudeConnection, change: { model: string } | { effort: string | null } | { permissionMode: PermissionMode },
  ): Promise<void> {
    const setting: SettingName = 'model' in change ? 'model' : 'effort' in change ? 'effort' : 'permissionMode'
    if ('permissionMode' in change) s.modeInFlight = true
    try {
      if ('model' in change) await conn.setModel(change.model)
      else if ('effort' in change) await conn.setEffort(change.effort)
      else await conn.setPermissionMode(change.permissionMode)
    } catch (err) {
      if (!conn.running || s.stopping === conn || s.conn !== conn) return
      throw new SettingsRefused(setting, message(err))
    } finally {
      if ('permissionMode' in change) s.modeInFlight = false
    }
    if ('model' in change) s.live.model = change.model
    else if ('effort' in change) s.live.effort = change.effort ?? undefined
    else s.live.permissionMode = change.permissionMode
  }

  /**
   * A change saved while Claude was starting came after the launch read its flags: send Claude each difference now,
   * before any queued message, so no turn runs on settings the session doesn't show. The requests are written at once,
   * outside the chain (no live request can be out before `s.conn` is set); the chain waits for their replies, so a later
   * change runs after them. Each change was recorded when saved. If Claude refuses one, meta goes back to what Claude
   * has, with a warning.
   */
  private sendChangedSinceLaunch(s: Session, conn: ClaudeConnection): void {
    const meta = s.log.meta
    // sendSetting writes its request before its first await, so these go to stdin in this order, now.
    const sends: Promise<void>[] = []
    if (meta.model !== s.live.model) sends.push(this.sendSetting(s, conn, { model: meta.model }))
    if ((meta.effort ?? null) !== (s.live.effort ?? null)) sends.push(this.sendSetting(s, conn, { effort: meta.effort ?? null }))
    if (meta.permissionMode !== s.live.permissionMode) sends.push(this.sendSetting(s, conn, { permissionMode: meta.permissionMode }))
    if (sends.length === 0) return
    const settled = Promise.allSettled(sends) // handled at once: a refusal is never an unhandled rejection
    void this.afterSettings(s, async () => {
      const refused = (await settled).find((r) => r.status === 'rejected')
      if (refused) {
        this.save(s, { ...s.live })
        this.record(s, { type: 'notice', level: 'warning', text: `${message(refused.reason)}. The session keeps Claude's current settings.` })
      }
      this.publish(s)
    })
  }

  /**
   * Claude reported its permission mode (system/init or system/status). A known mode that differs from meta is Claude's
   * own switch, unless a mode request is out or Claude has not been told the saved mode yet: then it is stale.
   */
  private followMode(s: Session, mode: string): void {
    if (!isPermissionMode(mode) || mode === s.log.meta.permissionMode) return
    if (s.modeInFlight || s.live.permissionMode !== s.log.meta.permissionMode) return
    s.live.permissionMode = mode
    this.save(s, { permissionMode: mode })
    this.record(s, { type: 'settings.changed', by: 'claude', setting: 'permissionMode', value: mode })
  }

  private flush(s: Session): void {
    const conn = s.conn
    while (conn && s.queue.length > 0) {
      const m = s.queue[0]
      try {
        conn.send(m.id, m.text, m.mode)
      } catch {
        return // Claude died; the rest stay queued for the next send
      }
      s.unstarted.add(m.id)
      s.queue.shift()
    }
  }

  private onExit(s: Session, conn: ClaudeConnection, exit: { code: number | null; stderrTail: string }): void {
    if (s.conn !== conn) return
    s.conn = undefined
    if (!s.removed) this.cancelUnstarted(s)
    const expected = s.stopping === conn
    if (expected) s.stopping = undefined
    s.claudeState = undefined
    s.toolsInFlight.clear()
    s.liveTasks = []
    s.draft.clear()
    if (!expected && !s.removed) {
      const why = exit.stderrTail.trim() || (exit.code === null ? 'no exit code' : `exit code ${exit.code}`)
      s.error = `Claude stopped unexpectedly: ${why}`
    }
    // The connection withdraws its decisions as it exits; this only catches any it missed.
    if (!s.removed) {
      for (const d of this.deps.inbox.list()) {
        if (d.sessionId === s.id) this.onEvent(s, { type: 'decision.closed', id: d.id, how: 'withdrawn' })
      }
    }
    this.publish(s)
  }

  private onEvent(s: Session, e: NormalizedEvent): void {
    if (s.removed) return
    try {
      // The last draft a tab sees before the finished text must be the whole text, not an older throttled one.
      if (e.type === 'assistant.text' && e.messageId !== undefined && e.messageId === s.draft.current?.messageId) s.draft.flush()
      this.record(s, e)
      s.lastActive = Date.now()
      switch (e.type) {
        case 'session.ready':
          this.setClaudeSessionId(s, e.claudeSessionId)
          this.deps.saveCache({ models: e.models, account: e.account, cliVersion: e.cliVersion })
            .catch((err) => console.warn(`Sennit could not save the Claude cache: ${message(err)}`))
          break
        case 'session.info':
          this.setClaudeSessionId(s, e.claudeSessionId)
          this.followMode(s, e.permissionMode)
          break
        case 'mode':
          this.followMode(s, e.permissionMode)
          break
        case 'state':
          s.claudeState = e.state
          break
        case 'tool.call':
          if (!e.parentToolUseId) s.toolsInFlight.set(e.id, { tool: e.name, summary: actionSummary(e.name, e.input) })
          break
        case 'tool.result':
          s.toolsInFlight.delete(e.id)
          break
        case 'user.queue':
          if (e.queue !== 'queued') s.unstarted.delete(e.id)
          break
        case 'background':
          s.liveTasks = e.tasks.map((t) => ({ id: t.id, ambient: t.ambient === true }))
          break
        case 'turn.done':
          s.toolsInFlight.clear()
          s.unread = true
          this.save(s, { lastActiveAt: new Date(s.lastActive).toISOString(), unread: true })
          void this.refreshBranch(s)
          break
        case 'decision.open': {
          const id = e.decision.id
          const decision = s.log.meta.workflow ? { ...e.decision, origin: s.log.meta.workflow } : e.decision
          this.deps.inbox.open(decision, (a) => this.answer(s, id, a))
          this.deps.broadcast({ type: 'decision.opened', decision })
          break
        }
        case 'decision.closed':
          this.deps.inbox.close(e.id)
          this.deps.broadcast({ type: 'decision.closed', id: e.id })
          break
      }
      this.publish(s)
    } catch (err) {
      // Never throw into the connection: it would stop delivering this session's events.
      console.error(`Sennit could not handle an event for session ${s.id}:`, err)
    }
  }

  /** The inbox's answer callback. A decision Claude no longer holds is gone: close the card everywhere. */
  private answer(s: Session, decisionId: string, a: DecisionAnswer): void {
    try {
      if (!s.conn) throw new Error('session not running')
      s.conn.answer(decisionId, a)
    } catch {
      this.deps.broadcast({ type: 'decision.closed', id: decisionId })
      this.publish(s)
      throw new InboxGone()
    }
  }

  private setClaudeSessionId(s: Session, id: string): void {
    if (id && id !== s.log.meta.claudeSessionId) this.save(s, { claudeSessionId: id })
  }
}
