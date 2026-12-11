import type { ToolResult } from '../claude/connection.ts'
import { isExternalRef, pushPending, ROLE_OF } from '../../shared/workflow.ts'
import type {
  CloneInfo, Feature, FeatureAction, NeedsYou, NeedsYouReason, ReviewIssue, ReviewRecord, ReviewSummary, SessionKind, Task,
  TaskLink, WorkflowGates, WorkflowRole,
} from '../../shared/workflow.ts'
import type { DepState } from './deps.ts'

export type MachineState = { feature: Feature; tasks: Task[] }
/**
 * Read by the runner just before the event is applied. `head` and `clean` are set once the feature has a clone.
 * `deps`: the state of each external dependency, by ref. `dependents`: one line per task in another feature that
 * depends on this one. `leak`: a local path into Sennit's folders found in the live task's commits (task_finished only).
 */
export type Ctx = {
  now: string; gates: WorkflowGates; head?: string; clean?: boolean
  deps?: Record<string, DepState>; dependents?: string[]; leak?: string
}
export type MachineAction = Exclude<FeatureAction, { type: 'set_tasks' | 'answer_ask' }>
export type MachineEvent =
  | { type: 'action'; action: MachineAction }
  | { type: 'session_started'; sessionId: string }
  | { type: 'session_failed'; sessionId?: string; error: string } // no sessionId: the create itself failed
  | { type: 'turn_ended'; sessionId: string }
  | { type: 'spec_saved'; sessionId: string; version: number }
  | { type: 'tasks_saved'; sessionId: string; tasks: Task[]; seq: number }
  | { type: 'task_finished'; sessionId: string; summary: string }
  | { type: 'review_reported'; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[] }
  | { type: 'clone_ready'; clone: CloneInfo; setupCommand?: string }
  | { type: 'push_finished'; commit: string; ok: boolean; error?: string }
  | { type: 'setup_finished'; ok: boolean; output: string }
  | { type: 'prepare_failed'; error: string }
  | { type: 'restarted' }
  | { type: 'gates_changed' } // the person saved settings: a push waiting on the gate may go now
  | { type: 'dependencies_changed' } // an upstream task in another feature changed: a blocked task may go now
  | { type: 'upstream_linked'; taskId: string; ok: true; links: TaskLink[] }
  | { type: 'upstream_linked'; taskId: string; ok: false; reason: 'stack_conflict' | 'link_failed'; detail: string }
export type Effect =
  /** `review`: the review a fixer answers, carried here so the runner never reads it back before it is written. */
  | { kind: 'start_session'; session: SessionKind; taskId?: string; review?: ReviewRecord }
  | { kind: 'send'; sessionId: string; text: string }
  | { kind: 'interrupt'; sessionId: string }
  | { kind: 'prepare' } // create the clone (or reuse feature.clone), copy includes, then setup
  | { kind: 'run_setup' }
  | { kind: 'write_review'; taskId: string; review: ReviewRecord }
  | { kind: 'push' } // push feature.push.target to the checkout, whatever it is when the push runs
  | { kind: 'link'; taskId: string } // bring the task's upstream work into the clone, then answer with upstream_linked
/** `error`: the action is refused (nothing changed). `reply`: what a tool call returns to Claude. */
export type StepResult = { state: MachineState; effects: Effect[]; reply?: ToolResult; error?: string }

export const WORKTREE_DETAIL = 'This feature was started in a worktree, which Sennit no longer runs. Finish it with your own tools in that folder, or delete it.'
export const RESUME_TEXT = 'Sennit paused you; carry on with the task.'
export const NOT_LIVE = 'This session is no longer the active one for this step in Sennit. Stop here.'
export const STOPPED_DETAIL = 'Claude stopped without finishing'
export const REVIEW_ROUND_LIMIT = 3
export const NO_COMMITS = 'Sennit found no new commits since you started. Commit your work on the current branch, then call mcp__sennit__finish_task again.'
export const DIRTY = 'Sennit found uncommitted changes in the working tree. Commit them (or remove what should not be kept), then call mcp__sennit__finish_task again.'
export const HANDED_TO_PERSON = 'Sennit has asked the person to look at this. Stop here.'
export const FINISHED_REPLY = 'Thanks. Sennit has your summary and takes it from here. Stop here.'
export const REVIEW_REPLY = 'Review recorded. Stop here.'
export const LINK_LEAK = (path: string): string =>
  `Your commits contain a local path into Sennit's folders (${path}). Take it out of the commits (amend or add a commit that removes it), keep the link only in files registered with mcp__sennit__register_link, then call mcp__sennit__finish_task again.`
export const REPLAN_DEPENDENTS = (lines: string[]): string => `${lines.join('; ')}. Confirm to replace the tasks.`
const SETUP_TAIL_LINES = 20

const TOOL_OF: Record<WorkflowRole, string> = {
  requirements: 'save_spec', planning: 'save_tasks', implementer: 'finish_task', reviewer: 'report_review', assessor: 'report_assessment',
}
export function nudgeText(kind: SessionKind): string {
  return `Please finish by calling mcp__sennit__${TOOL_OF[ROLE_OF[kind]]}.`
}

/** One event being applied: the working copy of the state, the effects so far, and how to finish. */
type Step = {
  s: MachineState
  ctx: Ctx
  effects: Effect[]
  reply?: ToolResult
}

export function step(state: MachineState, event: MachineEvent, ctx: Ctx): StepResult {
  const st: Step = { s: structuredClone(state), ctx, effects: [] }
  const refusal = handle(st, event)
  if (refusal !== undefined) return { state: structuredClone(state), effects: [], error: refusal }
  // An error reply keeps what the handler changed: task_finished's follow-up records followUpSent.
  if (JSON.stringify(st.s) !== JSON.stringify(state)) st.s.feature.updatedAt = ctx.now
  return { state: st.s, effects: st.effects, ...(st.reply ? { reply: st.reply } : {}) }
}

/** Applies the event to `st`. Returns an error string when the event is refused (nothing applies). */
function handle(st: Step, e: MachineEvent): string | undefined {
  switch (e.type) {
    case 'action': return onAction(st, e.action)
    case 'session_started': return onSessionStarted(st, e.sessionId)
    case 'session_failed': return onSessionFailed(st, e.sessionId, e.error)
    case 'turn_ended': return onTurnEnded(st, e.sessionId)
    case 'spec_saved': return onSpecSaved(st, e.sessionId, e.version)
    case 'tasks_saved': return onTasksSaved(st, e.sessionId, e.tasks, e.seq)
    case 'task_finished': return onTaskFinished(st, e.sessionId, e.summary)
    case 'review_reported': return onReviewReported(st, e.sessionId, e.result, e.issues)
    case 'clone_ready': return onCloneReady(st, e.clone, e.setupCommand)
    case 'push_finished': return onPushFinished(st, e.commit, e.ok, e.error)
    case 'setup_finished': return onSetupFinished(st, e.ok, e.output)
    case 'prepare_failed': return onPrepareFailed(st, e.error)
    case 'restarted': return onRestarted(st)
    case 'gates_changed': return gatesChanged(st)
    // A waiting first task with nothing live: the edit that removed the blocked task before it.
    case 'dependencies_changed': return recheck(st, ['blocked', 'waiting'])
    case 'upstream_linked': return e.ok ? onLinked(st, e.taskId, e.links) : onLinkFailed(st, e.taskId, e.reason, e.detail)
  }
}

function onAction(st: Step, a: MachineAction): string | undefined {
  switch (a.type) {
    case 'plan_it': return planIt(st)
    case 'replan': return replan(st, a.confirmReplace === true)
    case 'back_to_requirements': return backToRequirements(st)
    case 'start': return start(st)
    case 'pause': return pause(st)
    case 'resume': return resume(st)
    case 'retry': return retry(st, a.taskId)
    case 'continue_anyway': return continueAnyway(st)
    case 'nudge': return nudge(st)
    case 'approve': return approveAction(st, a.taskId)
    case 'request_changes': return requestChanges(st, a.taskId, a.note)
    case 'skip': return skip(st, a.taskId)
    case 'push': return pushAction(st)
    case 'start_task': return startTask(st, a.taskId)
    case 'remove_dependency': return removeDependency(st, a.taskId, a.ref)
  }
}

const wrongPhase = (st: Step, action: MachineAction['type']): string =>
  `${action} isn't possible while the feature is ${st.s.feature.phase}.`

// ---- shared steps ----

/** Starts a fresh session of `kind`, or queues it to start on resume when the feature is paused. */
function begin(st: Step, kind: SessionKind, taskId?: string, review?: ReviewRecord): void {
  const f = st.s.feature
  if (f.paused) {
    f.paused.resume = { kind: 'start', session: kind, ...(taskId !== undefined ? { taskId } : {}) }
    f.live = undefined
    return
  }
  f.live = {
    kind, ...(taskId !== undefined ? { taskId } : {}), ...(st.ctx.head !== undefined ? { startHead: st.ctx.head } : {}),
    toolCalled: false, followUpSent: false,
  }
  st.effects.push({
    kind: 'start_session', session: kind, ...(taskId !== undefined ? { taskId } : {}), ...(review !== undefined ? { review: structuredClone(review) } : {}),
  })
}

/** Marks the live step as needing you. `live` is kept, so a reply in the chat can still finish the step. */
function needYou(st: Step, reason: NeedsYouReason, detail: string, retry: NeedsYou['retry']): void {
  const needs: NeedsYou = { reason, detail, retry }
  const t = liveTask(st)
  if (t) {
    t.status = 'needs_you'
    t.needsYou = needs
  } else {
    st.s.feature.blocked = needs
  }
}

/** What the live step needs you for, if anything. */
function liveNeed(st: Step): NeedsYou | undefined {
  const t = liveTask(st)
  return t ? t.needsYou : st.s.feature.blocked
}

function liveTask(st: Step): Task | undefined {
  const id = st.s.feature.live?.taskId
  return id === undefined ? undefined : st.s.tasks.find((t) => t.id === id)
}

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)

/** The first task by order that is neither approved nor skipped. */
const firstOpen = (st: Step): Task | undefined => byOrder(st.s.tasks).find((t) => t.status !== 'approved' && t.status !== 'skipped')

/** The combined state of the task's dependencies in other features; undefined when it has none. A ref missing from `ctx.deps` waits. */
function externalState(st: Step, t: Task): DepState | undefined {
  const refs = t.dependsOn.filter(isExternalRef)
  if (refs.length === 0) return undefined
  const states = refs.map((ref): DepState => st.ctx.deps?.[ref] ?? { state: 'waiting' })
  const lost = states.flatMap((d) => (d.state === 'lost' ? [d.detail] : []))
  if (lost.length > 0) return { state: 'lost', detail: lost.join('; ') }
  return states.some((d) => d.state === 'waiting') ? { state: 'waiting' } : { state: 'met' }
}

/**
 * Starts the first waiting (or blocked) task, or finishes the feature. A task with dependencies in other features
 * is blocked until they are met, then linked before its implementer starts.
 */
function next(st: Step): void {
  const t = byOrder(st.s.tasks).find((x) => x.status === 'waiting' || x.status === 'blocked')
  if (!t) {
    st.s.feature.phase = 'done'
    movePushTarget(st, st.ctx.head)
    endLive(st)
    st.s.feature.paused = undefined // nothing left to resume
    return
  }
  const ext = externalState(st, t)
  if (ext?.state === 'lost') {
    t.status = 'needs_you' // no live session: `needYou` would look at the live task
    t.ready = undefined
    t.needsYou = { reason: 'dependency_lost', detail: ext.detail, retry: 'link' }
    return
  }
  if (ext?.state === 'waiting') {
    t.status = 'blocked'
    t.ready = undefined
    return
  }
  if (ext?.state === 'met') {
    if (t.status === 'blocked' && st.ctx.gates.dependencyStart === 'ask') {
      t.ready = true
      return
    }
    return link(st, t)
  }
  t.status = 'implementing'
  t.ready = undefined
  if (t.startCommit === undefined && st.ctx.head !== undefined) t.startCommit = st.ctx.head
  begin(st, 'implementer', t.id)
}

/**
 * Asks the runner to bring the task's upstream work into the clone; `upstream_linked` answers.
 * While paused the queue holds: the task waits, and Resume links it.
 */
function link(st: Step, t: Task): void {
  t.ready = undefined
  if (st.s.feature.paused) {
    t.status = 'waiting'
    return
  }
  t.status = 'implementing'
  st.s.feature.linking = t.id
  st.effects.push({ kind: 'link', taskId: t.id })
}

/**
 * Runs `next` when the feature is running with nothing in flight (not paused, no live session, no link) and the
 * first open task has one of `statuses`.
 */
function recheck(st: Step, statuses: Task['status'][]): undefined {
  const f = st.s.feature
  if (f.phase !== 'running' || f.paused || f.live || f.linking !== undefined) return
  const t = firstOpen(st)
  if (t && statuses.includes(t.status)) next(st)
}

/** What follows a task's committed work, by the task review gate. */
function afterWork(st: Step, t: Task): void {
  switch (st.ctx.gates.taskReview) {
    case 'agent': case 'agent_then_human': return startReview(st, t)
    case 'human': return toYourReview(st, t)
    case 'off': return approveTask(st, t)
  }
}

function startReview(st: Step, t: Task): void {
  t.round += 1
  t.status = 'agent_review'
  begin(st, 'reviewer', t.id)
}

function toYourReview(st: Step, t: Task): void {
  t.status = 'your_review'
  endLive(st)
}

function approveTask(st: Step, t: Task): void {
  t.status = 'approved'
  if (st.ctx.head !== undefined) t.endCommit = st.ctx.head
  t.needsYou = undefined
  endLive(st)
  movePushTarget(st, t.endCommit)
  next(st)
}

/** Points the push at `commit` (an approved task's end commit, or HEAD at done) and pushes it when the gate is auto. */
function movePushTarget(st: Step, commit: string | undefined): void {
  if (commit === undefined) return
  const f = st.s.feature
  const { error: _error, ...rest } = f.push ?? {}
  f.push = { ...rest, target: commit }
  if (commit !== f.push.pushed && st.ctx.gates.pushBack === 'auto' && !st.effects.some((e) => e.kind === 'push')) st.effects.push({ kind: 'push' })
}

/**
 * Clears `live`. A paused feature that would resume by messaging the old live session resumes with nothing instead.
 * (`begin` replaces `live` itself and, when paused, sets a `start` resume that is kept.)
 */
function endLive(st: Step): void {
  const f = st.s.feature
  const old = f.live?.sessionId
  f.live = undefined
  const r = f.paused?.resume
  if (r?.kind === 'message' && r.sessionId === old) f.paused!.resume = { kind: 'none' }
}

/** Interrupts the live session of task `taskId` if it has one and has not called its tool. */
function interruptTask(st: Step, taskId: string): void {
  const live = st.s.feature.live
  if (live?.sessionId && !live.toolCalled && live.taskId === taskId) st.effects.push({ kind: 'interrupt', sessionId: live.sessionId })
}

/** Interrupts the live planner if it has a session and has not saved its tasks. */
function interruptPlanner(st: Step): void {
  const live = st.s.feature.live
  if (live?.kind === 'planning' && live.sessionId && !live.toolCalled) st.effects.push({ kind: 'interrupt', sessionId: live.sessionId })
}

// ---- tool events ----

/** True (with the refusal reply set) when `sessionId` is not the live session. */
function notLive(st: Step, sessionId: string): boolean {
  if (st.s.feature.live?.sessionId === sessionId) return false
  st.reply = { ok: false, error: NOT_LIVE }
  return true
}

/** An accepted tool call: the live step's tool was called, and what it needed you for is cleared. */
function accept(st: Step): void {
  const live = st.s.feature.live!
  live.toolCalled = true
  const t = liveTask(st)
  if (t) t.needsYou = undefined
  else st.s.feature.blocked = undefined
}

function onSpecSaved(st: Step, sessionId: string, version: number): undefined {
  const f = st.s.feature
  if (f.phase !== 'requirements') {
    st.reply = { ok: false, error: `The spec can't change now: the feature is ${f.phase}. Ask the person to go back to requirements first.` }
    return
  }
  if (notLive(st, sessionId) || f.live!.kind !== 'requirements') {
    st.reply = { ok: false, error: NOT_LIVE }
    return
  }
  accept(st)
  f.specVersion = version
  f.live!.toolCalled = false // the chat continues
  st.reply = { ok: true, text: `Spec saved as version ${version}. The person moves on with Plan it when ready; you can keep talking and save again.` }
}

function onTasksSaved(st: Step, sessionId: string, tasks: Task[], seq: number): undefined {
  const f = st.s.feature
  if (notLive(st, sessionId) || f.phase !== 'planning' || f.live!.kind !== 'planning') {
    st.reply = { ok: false, error: NOT_LIVE }
    return
  }
  accept(st)
  st.s.tasks = structuredClone(tasks)
  f.taskSeq = seq
  f.tasksEdited = false
  endLive(st)
  if (f.paused) {
    f.paused = undefined // the person presses Start
    f.phase = 'plan_review'
  } else if (st.ctx.gates.planReview === 'auto') {
    f.phase = 'preparing'
    st.effects.push({ kind: 'prepare' })
  } else {
    f.phase = 'plan_review'
  }
  st.reply = { ok: true, text: `Saved ${tasks.length} tasks. Stop here.` }
}

/** The task status while a session of each task kind works on it. */
const WORKING: Record<'implementer' | 'fixer' | 'reviewer', Task['status']> = { implementer: 'implementing', fixer: 'fixing', reviewer: 'agent_review' }
type TaskKind = keyof typeof WORKING

/** The live task when the live session is one of `kinds` and its task is still with it; otherwise replies NOT_LIVE. */
function liveTaskFor(st: Step, sessionId: string, kinds: TaskKind[]): Task | undefined {
  if (notLive(st, sessionId)) return
  const kind = st.s.feature.live!.kind
  const t = liveTask(st)
  if (st.s.feature.phase === 'running' && t && (kinds as SessionKind[]).includes(kind)
    && (t.status === WORKING[kind as TaskKind] || t.status === 'needs_you')) return t
  st.reply = { ok: false, error: NOT_LIVE }
}

function onTaskFinished(st: Step, sessionId: string, summary: string): undefined {
  const t = liveTaskFor(st, sessionId, ['implementer', 'fixer'])
  if (!t) return
  const live = st.s.feature.live!
  accept(st)
  t.summary = summary
  const leak = st.ctx.leak
  if (leak !== undefined) {
    if (!live.followUpSent) {
      live.followUpSent = true
      live.toolCalled = false // the session carries on
      t.status = WORKING[live.kind as TaskKind]
      st.reply = { ok: false, error: LINK_LEAK(leak) }
    } else {
      needYou(st, 'local_link_committed', leak, live.kind)
      st.reply = { ok: true, text: HANDED_TO_PERSON }
    }
    return
  }
  const committed = st.ctx.head !== live.startHead
  if (committed && st.ctx.clean) {
    st.reply = { ok: true, text: FINISHED_REPLY }
    afterWork(st, t)
  } else if (!live.followUpSent) {
    live.followUpSent = true
    live.toolCalled = false // the session carries on
    t.status = WORKING[live.kind as TaskKind]
    st.reply = { ok: false, error: committed ? DIRTY : NO_COMMITS }
  } else {
    needYou(st, 'nothing_committed', committed ? 'Uncommitted changes were left' : 'Nothing was committed', live.kind)
    st.reply = { ok: true, text: HANDED_TO_PERSON }
  }
}

function onReviewReported(st: Step, sessionId: string, result: 'clean' | 'issues', issues: ReviewIssue[]): undefined {
  const t = liveTaskFor(st, sessionId, ['reviewer'])
  if (!t) return
  accept(st)
  const review: ReviewRecord = { pass: t.pass, round: t.round, sessionId, result, issues: structuredClone(issues), at: st.ctx.now }
  st.effects.push({ kind: 'write_review', taskId: t.id, review })
  const important = issues.filter((i) => i.severity === 'important').length
  const summary: ReviewSummary = {
    pass: t.pass, round: t.round, result, important, minor: issues.length - important, file: `${t.id}-${t.pass}-${t.round}.json`,
  }
  t.reviews.push(summary)
  st.reply = { ok: true, text: REVIEW_REPLY }
  if (important > 0) {
    if (t.round - (t.roundBase ?? 0) >= REVIEW_ROUND_LIMIT) {
      needYou(st, 'review_limit', 'Three agent reviews in a row found important issues', 'reviewer')
    } else {
      t.status = 'fixing'
      begin(st, 'fixer', t.id, review)
    }
    return
  }
  const gate = st.ctx.gates.taskReview
  if (gate === 'agent_then_human' || gate === 'human') toYourReview(st, t)
  else approveTask(st, t)
}

// ---- link events ----

function onLinked(st: Step, taskId: string, links: TaskLink[]): undefined {
  const f = st.s.feature
  const t = st.s.tasks.find((x) => x.id === taskId)
  if (f.linking !== taskId || !t) return // a stale result
  f.linking = undefined
  t.links = structuredClone(links)
  if (t.startCommit === undefined && st.ctx.head !== undefined) t.startCommit = st.ctx.head // after a stacked merge
  begin(st, 'implementer', t.id)
}

function onLinkFailed(st: Step, taskId: string, reason: 'stack_conflict' | 'link_failed', detail: string): undefined {
  const f = st.s.feature
  const t = st.s.tasks.find((x) => x.id === taskId)
  if (f.linking !== taskId || !t) return // a stale result
  f.linking = undefined
  t.status = 'needs_you'
  t.needsYou = { reason, detail, retry: 'link' }
}

// ---- session events ----

function onSessionStarted(st: Step, sessionId: string): undefined {
  const f = st.s.feature
  const live = f.live
  if (!live || live.sessionId) return
  live.sessionId = sessionId
  if (live.kind === 'requirements') {
    f.requirementsSessionId = sessionId
  } else if (live.kind === 'planning') {
    f.planningSessionIds.push(sessionId)
  } else if (live.kind === 'assessor') {
    // Task 6 records assessor sessions.
  } else {
    const t = liveTask(st)
    t?.sessions.push({ sessionId, kind: live.kind, pass: t.pass, round: t.round, startHead: live.startHead!, at: st.ctx.now })
  }
}

function onSessionFailed(st: Step, sessionId: string | undefined, error: string): undefined {
  const f = st.s.feature
  const live = f.live
  if (!live) return
  const isLive = sessionId === undefined ? !live.sessionId : sessionId === live.sessionId
  if (!isLive || live.kind === 'requirements') return
  if (f.paused) f.paused.resume = { kind: 'none' } // nothing left to message
  if (liveNeed(st)) return
  needYou(st, 'session_failed', error, live.kind)
}

function onTurnEnded(st: Step, sessionId: string): undefined {
  const f = st.s.feature
  const live = f.live
  if (!live || live.sessionId !== sessionId || live.toolCalled || f.paused || live.kind === 'requirements' || liveNeed(st)) return
  needYou(st, 'stopped_without_finishing', STOPPED_DETAIL, live.kind)
}

// ---- preparing events ----

function onCloneReady(st: Step, clone: CloneInfo, setupCommand: string | undefined): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing') return
  f.clone = structuredClone(clone)
  if (setupCommand) {
    f.setup = { status: 'running', command: setupCommand, output: '' }
    st.effects.push({ kind: 'run_setup' })
  } else {
    f.phase = 'running'
    next(st)
  }
}

function onPushFinished(st: Step, commit: string, ok: boolean, error: string | undefined): undefined {
  const f = st.s.feature
  if (!ok) {
    f.push = { ...f.push, error: error ?? 'The push failed.' }
    return
  }
  const { error: _error, ...rest } = f.push ?? {}
  f.push = { ...rest, pushed: commit }
  if (f.push.target !== f.push.pushed && st.ctx.gates.pushBack === 'auto') st.effects.push({ kind: 'push' })
}

function onSetupFinished(st: Step, ok: boolean, output: string): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing' || f.setup?.status !== 'running') return
  f.setup.output = output
  if (ok) {
    f.setup.status = 'ok'
    f.phase = 'running'
    next(st)
  } else {
    f.setup.status = 'failed'
    f.blocked = { reason: 'setup_failed', detail: output.trimEnd().split(/\r?\n/).slice(-SETUP_TAIL_LINES).join('\n'), retry: 'setup' }
  }
}

function onPrepareFailed(st: Step, error: string): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing') return
  f.blocked = { reason: 'setup_failed', detail: error, retry: 'prepare' }
}

/**
 * A push queued or never run (before a restart, or while the gate was ask or off) goes out now the gate is auto,
 * whatever the phase; a failed one waits for Retry push.
 */
function pushIfWaiting(st: Step): undefined {
  const f = st.s.feature
  if (pushPending(f) && f.push?.error === undefined && st.ctx.gates.pushBack === 'auto') st.effects.push({ kind: 'push' })
}

/** The person saved settings: a waiting push may go, and with dependencyStart auto a ready blocked task starts. */
function gatesChanged(st: Step): undefined {
  pushIfWaiting(st)
  // Only a ready task: the runner reads no HEAD for this event, which a task starting without a link would need.
  if (st.ctx.gates.dependencyStart === 'auto' && firstOpen(st)?.ready) recheck(st, ['blocked'])
}

function onRestarted(st: Step): undefined {
  const f = st.s.feature
  if (f.worktree && !f.clone && (f.phase === 'preparing' || f.phase === 'running')) {
    f.blocked = { reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' }
    return
  }
  pushIfWaiting(st)
  if (f.phase === 'running' && !f.live) {
    // Nothing to message: a blocked task, or a link that was in flight, waits for Resume to re-check.
    const linking = f.linking !== undefined ? st.s.tasks.find((t) => t.id === f.linking) : undefined
    if (f.linking !== undefined) {
      f.linking = undefined
      if (linking) linking.status = 'waiting'
    }
    const t = firstOpen(st)
    if (!f.paused && (linking || t?.status === 'blocked')) f.paused = { resume: { kind: 'none' } }
    return
  }
  if (f.phase === 'planning' || f.phase === 'running') {
    const live = f.live
    if (f.paused || !live) return
    if (live.sessionId && !live.toolCalled) {
      f.paused = { resume: { kind: 'message', sessionId: live.sessionId } }
    } else if (!live.sessionId) {
      f.paused = { resume: { kind: 'start', session: live.kind, ...(live.taskId !== undefined ? { taskId: live.taskId } : {}) } }
      f.live = undefined
    }
  } else if (f.phase === 'preparing') {
    if (f.setup?.status === 'running') f.setup.status = 'failed'
    f.blocked ??= { reason: 'setup_failed', detail: 'Sennit restarted while preparing the clone.', retry: 'prepare' }
  }
}

// ---- actions ----

function planIt(st: Step): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'requirements') return wrongPhase(st, 'plan_it')
  if (!(f.specVersion > 0)) return 'Save a spec first.'
  f.phase = 'planning'
  begin(st, 'planning')
}

function replan(st: Step, confirmReplace: boolean): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'planning' && f.phase !== 'plan_review') return wrongPhase(st, 'replan')
  if (st.ctx.dependents?.length && !confirmReplace) return REPLAN_DEPENDENTS(st.ctx.dependents)
  if (st.s.tasks.length > 0 && f.tasksEdited && !confirmReplace) return "You've edited the tasks. Confirm to replace them."
  interruptPlanner(st)
  f.blocked = undefined
  f.phase = 'planning'
  begin(st, 'planning')
}

function backToRequirements(st: Step): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'planning' && f.phase !== 'plan_review') return wrongPhase(st, 'back_to_requirements')
  interruptPlanner(st)
  f.phase = 'requirements'
  f.blocked = undefined
  endLive(st)
  f.paused = undefined // requirements can't be paused
  f.live = {
    kind: 'requirements', ...(f.requirementsSessionId !== undefined ? { sessionId: f.requirementsSessionId } : {}),
    toolCalled: false, followUpSent: false,
  }
}

function start(st: Step): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'plan_review') return wrongPhase(st, 'start')
  if (st.s.tasks.length === 0) return 'Add at least one task first.'
  f.phase = 'preparing'
  st.effects.push({ kind: 'prepare' })
}

function pause(st: Step): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'planning' && f.phase !== 'running') return 'Only a planning or running feature can be paused.'
  if (f.paused) return 'The feature is already paused.'
  const live = f.live
  if (live && !live.sessionId) return 'Sennit is starting a session; try again in a moment.'
  if (live?.sessionId && !live.toolCalled) {
    st.effects.push({ kind: 'interrupt', sessionId: live.sessionId })
    f.paused = { resume: { kind: 'message', sessionId: live.sessionId } }
  } else {
    f.paused = { resume: { kind: 'none' } }
  }
}

function resume(st: Step): string | undefined {
  const f = st.s.feature
  if (!f.paused) return 'The feature is not paused.'
  const r = f.paused.resume
  f.paused = undefined
  if (r.kind === 'message') {
    st.effects.push({ kind: 'send', sessionId: r.sessionId, text: RESUME_TEXT })
    if (f.live?.sessionId === r.sessionId) f.live.toolCalled = false
  } else if (r.kind === 'start') {
    begin(st, r.session, r.taskId)
  } else {
    recheck(st, ['blocked', 'waiting']) // a blocked feature, or a link lost at a restart
  }
}

function retry(st: Step, taskId: string | undefined): string | undefined {
  const f = st.s.feature
  if (startedInWorktree(st)) return WORKTREE_DETAIL
  if (taskId !== undefined) return retryTask(st, taskId)
  const blocked = f.blocked
  if (f.phase === 'preparing' && blocked) {
    f.blocked = undefined
    if (blocked.retry === 'setup') {
      if (f.setup) f.setup = { status: 'running', command: f.setup.command, output: '' }
      st.effects.push({ kind: 'run_setup' })
    } else {
      st.effects.push({ kind: 'prepare' }) // the following clone_ready resets setup
    }
    return
  }
  if (f.phase === 'planning' && blocked) {
    f.blocked = undefined
    begin(st, 'planning')
    return
  }
  return wrongPhase(st, 'retry')
}

function continueAnyway(st: Step): string | undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing' || f.blocked?.retry !== 'setup') return wrongPhase(st, 'continue_anyway')
  f.blocked = undefined
  f.phase = 'running'
  next(st)
}

function pushAction(st: Step): string | undefined {
  const f = st.s.feature
  if (!pushPending(f)) return 'Nothing to push.'
  delete f.push!.error
  st.effects.push({ kind: 'push' })
}

function nudge(st: Step): string | undefined {
  const live = st.s.feature.live
  if (!live?.sessionId || liveNeed(st)?.reason !== 'stopped_without_finishing') return 'Nothing to nudge.'
  st.effects.push({ kind: 'send', sessionId: live.sessionId, text: nudgeText(live.kind) })
}

// ---- task actions ----

/** A legacy feature whose work is in a worktree Sennit no longer runs: nothing here can carry it on. */
const startedInWorktree = (st: Step): boolean => st.s.feature.blocked?.reason === 'started_in_worktree'

/** The task `taskId` when the feature is running and the task's status is one of `statuses` (or any); otherwise the refusal text. */
function taskIn(st: Step, action: MachineAction['type'], taskId: string, statuses: Task['status'][] | 'any'): Task | string {
  if (startedInWorktree(st)) return WORKTREE_DETAIL
  if (st.s.feature.phase !== 'running') return wrongPhase(st, action)
  const t = st.s.tasks.find((x) => x.id === taskId)
  if (!t) return `Unknown task ${taskId}.`
  if (statuses !== 'any' && !statuses.includes(t.status)) return `Task ${taskId} is ${t.status}; that isn't possible now.`
  return t
}

function approveAction(st: Step, taskId: string): string | undefined {
  const t = taskIn(st, 'approve', taskId, ['your_review', 'needs_you'])
  if (typeof t === 'string') return t
  interruptTask(st, t.id) // never leave it working while the next task starts in the same clone
  approveTask(st, t)
}

function requestChanges(st: Step, taskId: string, note: string): string | undefined {
  const t = taskIn(st, 'request_changes', taskId, ['your_review', 'needs_you'])
  if (typeof t === 'string') return t
  if (t.needsYou?.retry === 'link') return "Retry or remove the dependency first: this task hasn't been linked to the work it depends on."
  const text = note.trim()
  if (!text) return 'Say what should change.'
  interruptTask(st, t.id)
  t.pass += 1
  t.round = 0
  t.roundBase = 0
  t.note = text
  t.needsYou = undefined
  t.status = 'implementing'
  begin(st, 'implementer', t.id)
}

function skip(st: Step, taskId: string): string | undefined {
  const t = taskIn(st, 'skip', taskId, ['your_review', 'needs_you'])
  if (typeof t === 'string') return t
  interruptTask(st, t.id)
  t.status = 'skipped'
  if (st.ctx.head !== undefined) t.endCommit = st.ctx.head
  t.needsYou = undefined
  endLive(st)
  next(st)
}

function retryTask(st: Step, taskId: string): string | undefined {
  const t = taskIn(st, 'retry', taskId, ['needs_you'])
  if (typeof t === 'string') return t
  const kind = t.needsYou?.retry
  if (kind === 'link') {
    t.status = 'waiting'
    t.needsYou = undefined
    next(st)
    return
  }
  if (kind !== 'implementer' && kind !== 'fixer' && kind !== 'reviewer') return `Task ${taskId} is ${t.status}; that isn't possible now.`
  interruptTask(st, t.id)
  t.needsYou = undefined
  if (kind === 'reviewer') {
    t.roundBase = t.round // rounds only go up within a pass: earlier reviews keep their files
    startReview(st, t)
  } else {
    t.status = WORKING[kind]
    begin(st, kind, t.id)
  }
}

function startTask(st: Step, taskId: string): string | undefined {
  const t = taskIn(st, 'start_task', taskId, 'any')
  if (typeof t === 'string') return t
  if (t.status !== 'blocked' || !t.ready) return `Task ${taskId} isn't ready to start.`
  link(st, t)
}

/** Why a task that never got linked needs you: Remove dependency is offered for these. */
const LINK_REASONS: (NeedsYouReason | undefined)[] = ['dependency_lost', 'stack_conflict', 'link_failed']

function removeDependency(st: Step, taskId: string, ref: string): string | undefined {
  const t = taskIn(st, 'remove_dependency', taskId, ['blocked', 'needs_you'])
  if (typeof t === 'string') return t
  if (t.status === 'needs_you' && !LINK_REASONS.includes(t.needsYou?.reason)) return `Task ${taskId} is ${t.status}; that isn't possible now.`
  if (!t.dependsOn.includes(ref)) return `Task ${taskId} doesn't depend on ${ref}.`
  t.dependsOn = t.dependsOn.filter((r) => r !== ref)
  if (t.status === 'needs_you') {
    t.status = 'waiting'
    t.needsYou = undefined
  }
  recheck(st, ['blocked', 'waiting'])
}
