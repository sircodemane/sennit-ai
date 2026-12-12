import { randomUUID } from 'node:crypto'
import type { ToolResult } from '../claude/connection.ts'
import { isExternalRef, pushPending, ROLE_OF } from '../../shared/workflow.ts'
import type {
  Ask, CloneInfo, Feature, FeatureAction, NeedsYou, NeedsYouReason, NewFeatureAsk, PendingRequest, ReviewIssue, ReviewRecord, ReviewSummary,
  SessionKind, Task, TaskLink, TaskRequestAsk, WorkflowGates, WorkflowRole,
} from '../../shared/workflow.ts'
import type { DepState } from './deps.ts'
import type { AssessmentReport } from './tools.ts'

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
  | { type: 'prepare_failed'; error: string; reason?: 'git_identity_missing' }
  | { type: 'restarted' }
  | { type: 'gates_changed' } // the person saved settings: a push waiting on the gate may go now
  | { type: 'dependencies_changed' } // an upstream task in another feature changed: a blocked task may go now
  | { type: 'upstream_linked'; taskId: string; ok: true; links: TaskLink[] }
  | { type: 'upstream_linked'; taskId: string; ok: false; reason: 'stack_conflict' | 'link_failed'; detail: string }
  | { type: 'assess_due'; assessmentId: string; messageIds: number[] }
  | { type: 'assessor_started'; assessmentId: string; sessionId: string }
  | { type: 'assessor_failed'; assessmentId: string; error: string } // the create failed
  /** `tasks`: the runner's validated result of the report's edits. */
  | { type: 'assessment_reported'; sessionId: string; report: AssessmentReport; senders: { featureId: string; title: string }[]; tasks?: Task[]; seq?: number }
  | { type: 'task_requested'; sessionId: string; taskId: string; request: PendingRequest; ask?: NewFeatureAsk }
  | { type: 'request_received'; ask: TaskRequestAsk }
  | { type: 'request_answered'; requestId: string; accepted: true; ref: string }
  | { type: 'request_answered'; requestId: string; accepted: false; note: string }
  | { type: 'request_target_created'; requestId: string; featureId: string }
  | { type: 'ask_answered'; askId: string; accept: boolean; tasks?: Task[]; seq?: number }
  | { type: 'asks_withdrawn'; askIds: string[] }
export type Effect =
  /** `review`: the review a fixer answers, carried here so the runner never reads it back before it is written. */
  | { kind: 'start_session'; session: SessionKind; taskId?: string; review?: ReviewRecord }
  /** `mode`: unset means `next`. */
  | { kind: 'send'; sessionId: string; text: string; mode?: 'next' | 'later' }
  | { kind: 'start_assessor' } // start a session for feature.assessor, then answer with assessor_started or assessor_failed
  | { kind: 'release_assessment'; assessmentId: string } // put a dismissed assessment's messages back, for the next one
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
export const REQUESTED_REPLY = (target: string): string =>
  `Sennit sent the request to ${target}. Commit what you have, then call mcp__sennit__finish_task with a summary of what is done and that the task waits on the request. Sennit resumes this task in a new session once the requested task is approved.`
export const PARKED_REPLY = 'Sennit has your work so far. This task resumes in a new session once the requested task is approved. Stop here.'
export const ASSESSED_REPLY = 'Assessment recorded. Stop here.'
export const ASSESSOR_STOPPED = 'Claude stopped without reporting its assessment'
export const TELL_RUNNING = (text: string): string => `News from other features, from Sennit: ${text}`
export const CARD_GONE = 'That card is no longer open.'
export const NO_NEW_FEATURE = 'No new feature was started for it.'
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
    case 'prepare_failed': return onPrepareFailed(st, e.error, e.reason)
    case 'restarted': return onRestarted(st)
    case 'gates_changed': return gatesChanged(st)
    // A waiting first task with nothing live: the edit that removed the blocked task before it.
    case 'dependencies_changed': return recheck(st, ['blocked', 'waiting'])
    case 'upstream_linked': return e.ok ? onLinked(st, e.taskId, e.links) : onLinkFailed(st, e.taskId, e.reason, e.detail)
    case 'assess_due': return assessDue(st, e.assessmentId, e.messageIds)
    case 'assessor_started': return onAssessorStarted(st, e.assessmentId, e.sessionId)
    case 'assessor_failed': return onAssessorFailed(st, e.assessmentId, e.error)
    case 'assessment_reported': return onAssessmentReported(st, e)
    case 'task_requested': return onTaskRequested(st, e.sessionId, e.taskId, e.request, e.ask)
    case 'request_received': return addAsk(st, e.ask)
    case 'request_answered': return e.accepted ? onRequestAccepted(st, e.requestId, e.ref) : onRequestDeclined(st, e.requestId, e.note)
    case 'request_target_created': return onRequestTargetCreated(st, e.requestId, e.featureId)
    case 'ask_answered': return onAskAnswered(st, e.askId, e.accept, e.tasks, e.seq)
    case 'asks_withdrawn': return withdrawAsks(st, e.askIds)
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
    case 'dismiss_assessor': return dismissAssessor(st)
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

/**
 * The combined state of the task's dependencies in other features; undefined when it has none. A ref missing from
 * `ctx.deps` waits, and so does a pending request to another feature (a declined one counts for nothing).
 */
function externalState(st: Step, t: Task): DepState | undefined {
  const refs = t.dependsOn.filter(isExternalRef)
  const requests = (t.requested ?? []).filter((r) => r.state === 'pending')
  if (refs.length === 0 && requests.length === 0) return undefined
  const states = refs.map((ref): DepState => st.ctx.deps?.[ref] ?? { state: 'waiting' })
  if (requests.length > 0) states.push({ state: 'waiting' })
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
  t.ready = undefined
  if (t.startCommit === undefined && st.ctx.head !== undefined) t.startCommit = st.ctx.head
  beginWork(st, t)
}

/** Starts the task's implementer, or its fixer again when a fixer parked it: a parked task resumes here. */
function beginWork(st: Step, t: Task): void {
  const kind = t.parked ?? 'implementer'
  t.parked = undefined
  t.status = WORKING[kind]
  begin(st, kind, t.id)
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
  if (f.phase !== 'running' || f.paused || f.blocked || f.live || f.linking !== undefined) return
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
  if (t.parked) return finishParked(st, t)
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

/**
 * A task that requested work from another feature finishes for now: no review (nothing being committed is fine), it
 * waits blocked on the request and resumes in a new session. A dirty tree still gets one follow-up.
 */
function finishParked(st: Step, t: Task): undefined {
  const live = st.s.feature.live!
  if (!st.ctx.clean) {
    if (!live.followUpSent) {
      live.followUpSent = true
      live.toolCalled = false // the session carries on
      t.status = WORKING[live.kind as TaskKind]
      st.reply = { ok: false, error: DIRTY }
    } else {
      needYou(st, 'nothing_committed', 'Uncommitted changes were left', live.kind)
      st.reply = { ok: true, text: HANDED_TO_PERSON }
    }
    return
  }
  endLive(st)
  const requested = t.requested ?? []
  const declined = requested.filter((r) => r.state === 'declined').at(-1)
  if (declined && !requested.some((r) => r.state === 'pending')) {
    // Declined while the session still worked: the person decides, as when it is declined later.
    t.status = 'needs_you'
    t.needsYou = declinedNeed(declined)
    st.reply = { ok: true, text: HANDED_TO_PERSON }
    return
  }
  t.status = 'blocked'
  st.reply = { ok: true, text: PARKED_REPLY }
  next(st)
}

const declinedNeed = (r: PendingRequest): NeedsYou => ({
  reason: 'request_declined', detail: `${r.targetTitle} declined "${r.title}": ${r.note ?? ''}`, retry: 'link',
  declined: { ...(r.featureId !== undefined ? { featureId: r.featureId } : {}), targetTitle: r.targetTitle, title: r.title, note: r.note ?? '' },
})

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
  beginWork(st, t)
}

function onLinkFailed(st: Step, taskId: string, reason: 'stack_conflict' | 'link_failed', detail: string): undefined {
  const f = st.s.feature
  const t = st.s.tasks.find((x) => x.id === taskId)
  if (f.linking !== taskId || !t) return // a stale result
  f.linking = undefined
  t.status = 'needs_you'
  // An upstream deleted or skipped mid-link: say so, not what git said about it.
  const ext = externalState(st, t)
  t.needsYou = ext?.state === 'lost' ? { reason: 'dependency_lost', detail: ext.detail, retry: 'link' } : { reason, detail, retry: 'link' }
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
  } else if (live.kind !== 'assessor') { // never live: an assessor runs beside the live session (assessor_started)
    const t = liveTask(st)
    t?.sessions.push({ sessionId, kind: live.kind, pass: t.pass, round: t.round, startHead: live.startHead!, at: st.ctx.now })
  }
}

/** True when `sessionId` is the assessor's session; one that has not reported fails with `error`. */
function assessorEnded(st: Step, sessionId: string | undefined, error: string): boolean {
  const a = st.s.feature.assessor
  if (sessionId === undefined || a?.sessionId !== sessionId) return false
  if (!a.toolCalled && a.status !== 'failed') {
    a.status = 'failed'
    a.error = error
  }
  return true
}

function onSessionFailed(st: Step, sessionId: string | undefined, error: string): undefined {
  if (assessorEnded(st, sessionId, error)) return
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
  if (assessorEnded(st, sessionId, ASSESSOR_STOPPED)) return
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

function onPrepareFailed(st: Step, error: string, reason: 'git_identity_missing' | undefined): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing') return
  f.blocked = { reason: reason ?? 'setup_failed', detail: error, retry: 'prepare' }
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
  // Only a ready task whose dependencies are still met, so it links: the runner reads no HEAD for this event, which a
  // task starting without a link would need. One whose refs an edit dropped starts at the edit's dependencies_changed.
  const t = firstOpen(st)
  if (st.ctx.gates.dependencyStart === 'auto' && t?.ready && externalState(st, t)?.state === 'met') recheck(st, ['blocked'])
}

function onRestarted(st: Step): undefined {
  const f = st.s.feature
  // Its session is gone: the runner releases its messages for the next batch. A failed one waits for Retry.
  if (f.assessor && f.assessor.status !== 'failed') f.assessor = undefined
  if (f.worktree && !f.clone && (f.phase === 'preparing' || f.phase === 'running')) {
    f.blocked = { reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' }
    return
  }
  pushIfWaiting(st)
  if (f.phase === 'running' && !f.live) {
    // Nothing to message: a link that was in flight, or a blocked task whose dependencies changed while Sennit was
    // down, waits for Resume to re-check. One still waiting on another feature has nothing to resume, nor does a
    // ready one waiting on the person's Start.
    const linking = f.linking !== undefined ? st.s.tasks.find((t) => t.id === f.linking) : undefined
    if (f.linking !== undefined) {
      f.linking = undefined
      if (linking) linking.status = 'waiting'
    }
    const t = firstOpen(st)
    const ext = t?.status === 'blocked' ? externalState(st, t) : undefined
    const settled = ext?.state === 'waiting' || (ext?.state === 'met' && t?.ready && st.ctx.gates.dependencyStart === 'ask')
    if (!f.paused && (linking || (t?.status === 'blocked' && !settled))) f.paused = { resume: { kind: 'none' } }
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
  // In featureAttention's order: the feature's own block first, then a failed assessor.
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
  const a = f.assessor
  if (a?.status === 'failed') {
    f.assessor = { id: a.id, status: 'starting', messageIds: a.messageIds, toolCalled: false }
    st.effects.push({ kind: 'start_assessor' })
    return
  }
  return wrongPhase(st, 'retry')
}

/** Drops a failed assessor; the runner puts its messages back, for the next assessment. */
function dismissAssessor(st: Step): string | undefined {
  const f = st.s.feature
  const a = f.assessor
  if (a?.status !== 'failed') return 'No failed assessment to dismiss.'
  f.assessor = undefined
  st.effects.push({ kind: 'release_assessment', assessmentId: a.id })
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
    // A declined request: the task runs again in the kind it parked as, its declined entries kept for the message.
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

// ---- the assessor, asks and task requests ----

/** Starts an assessor for the batch, whatever the phase; at most one runs at a time. */
function assessDue(st: Step, id: string, messageIds: number[]): undefined {
  const f = st.s.feature
  if (f.assessor || messageIds.length === 0) return
  f.assessor = { id, status: 'starting', messageIds: [...messageIds], toolCalled: false }
  st.effects.push({ kind: 'start_assessor' })
}

function onAssessorStarted(st: Step, id: string, sessionId: string): undefined {
  const f = st.s.feature
  const a = f.assessor
  if (a?.id !== id || a.status !== 'starting') return // a stale start
  a.sessionId = sessionId
  a.status = 'running'
  ;(f.assessorSessionIds ??= []).push(sessionId)
}

function onAssessorFailed(st: Step, id: string, error: string): undefined {
  const a = st.s.feature.assessor
  if (a?.id !== id || a.status !== 'starting') return
  a.status = 'failed'
  a.error = error
}

function onAssessmentReported(st: Step, e: Extract<MachineEvent, { type: 'assessment_reported' }>): undefined {
  const f = st.s.feature
  const a = f.assessor
  if (!a?.sessionId || a.sessionId !== e.sessionId) {
    st.reply = { ok: false, error: NOT_LIVE }
    return
  }
  const { report, sessionId } = e
  f.assessor = undefined
  st.reply = { ok: true, text: ASSESSED_REPLY }
  for (const r of report.requests) {
    const ask = f.asks?.find((k): k is TaskRequestAsk => k.kind === 'task_request' && k.messageId === r.messageId)
    if (ask) {
      ask.size = r.size
      ask.sizeNote = r.note
    }
  }
  const at = st.ctx.now
  let changed = false
  if (report.result === 'escalate') {
    addAsk(st, {
      id: randomUUID(), at, kind: 'escalation', messageIds: a.messageIds, senders: e.senders.map((x) => x.title), from: e.senders, sessionId, reasoning: report.reasoning,
      suggestion: report.suggestion ?? '', edits: report.taskEdits,
    })
  } else if (st.ctx.gates.absorbChanges === 'auto') {
    changed = applyTasks(st, e.tasks, e.seq)
    recordCalls(st, report.calls, a.messageIds, sessionId)
    tellLive(st, report.tellRunning)
  } else if (report.calls.length > 0 || report.taskEdits.length > 0 || report.tellRunning !== undefined) {
    addAsk(st, {
      id: randomUUID(), at, kind: 'apply_calls', messageIds: a.messageIds, sessionId, calls: report.calls, edits: report.taskEdits,
      ...(report.tellRunning !== undefined ? { tellRunning: report.tellRunning } : {}),
    })
  }
  if (changed) recheck(st, ['blocked', 'waiting'])
}

/** Replaces the tasks with the runner's validated result, when it gave one. True when it did. */
function applyTasks(st: Step, tasks: Task[] | undefined, seq: number | undefined): boolean {
  if (tasks === undefined) return false
  st.s.tasks = structuredClone(tasks)
  if (seq !== undefined) st.s.feature.taskSeq = seq
  return true
}

function recordCalls(st: Step, calls: { text: string; taskId?: string }[], messageIds: number[], sessionId: string): void {
  if (calls.length === 0) return
  const f = st.s.feature
  for (const c of calls) {
    (f.calls ??= []).push({
      id: randomUUID(), text: c.text, ...(c.taskId !== undefined ? { taskId: c.taskId } : {}), messageIds: [...messageIds], sessionId, at: st.ctx.now,
    })
  }
}

/**
 * Queues `text` for the live implementer or fixer, at the end of its turn, when it is still working. Never while paused:
 * a send would wake the interrupted session.
 */
function tellLive(st: Step, text: string | undefined): void {
  const f = st.s.feature
  const live = f.live
  if (!text || f.paused || !live?.sessionId || live.toolCalled || (live.kind !== 'implementer' && live.kind !== 'fixer')) return
  st.effects.push({ kind: 'send', sessionId: live.sessionId, text: TELL_RUNNING(text), mode: 'later' })
}

function addAsk(st: Step, ask: Ask): undefined {
  (st.s.feature.asks ??= []).push(structuredClone(ask))
}

/**
 * A task request from the live implementer or fixer parks its task; one from the assessor is for a task that has not
 * started, which only waits on it.
 */
function onTaskRequested(st: Step, sessionId: string, taskId: string, request: PendingRequest, ask: NewFeatureAsk | undefined): undefined {
  const f = st.s.feature
  if (f.live?.sessionId === sessionId) {
    const t = liveTaskFor(st, sessionId, ['implementer', 'fixer'])
    if (!t) return
    ;(t.requested ??= []).push(structuredClone(request))
    t.parked = f.live.kind === 'fixer' ? 'fixer' : 'implementer'
    st.reply = { ok: true, text: REQUESTED_REPLY(request.targetTitle) }
  } else if (f.assessor?.sessionId === sessionId) {
    const t = st.s.tasks.find((x) => x.id === taskId)
    if (!t) {
      st.reply = { ok: false, error: `Unknown task ${taskId}.` }
      return
    }
    if (t.status !== 'waiting' && t.status !== 'blocked') {
      st.reply = { ok: false, error: `Task ${taskId} has started; request only for a waiting task.` }
      return
    }
    ;(t.requested ??= []).push(structuredClone(request))
    st.reply = { ok: true, text: `Sennit sent the request to ${request.targetTitle}.` }
  } else {
    st.reply = { ok: false, error: NOT_LIVE }
    return
  }
  if (ask) addAsk(st, ask)
}

/** The task holding request `requestId`, and the request. */
function findRequest(st: Step, requestId: string): { t: Task; r: PendingRequest } | undefined {
  for (const t of st.s.tasks) {
    const r = t.requested?.find((x) => x.id === requestId)
    if (r) return { t, r }
  }
}

function onRequestAccepted(st: Step, requestId: string, ref: string): undefined {
  const found = findRequest(st, requestId)
  if (!found || found.r.state !== 'pending') return // stale, or already declined
  const { t } = found
  const rest = t.requested!.filter((x) => x.id !== requestId)
  t.requested = rest.length > 0 ? rest : undefined
  if (!t.dependsOn.includes(ref)) t.dependsOn.push(ref)
  recheck(st, ['blocked', 'waiting'])
}

/** The request is marked declined; a task waiting on it (not live, no other request pending) needs you, and Retry runs it again. */
function onRequestDeclined(st: Step, requestId: string, note: string): undefined {
  const found = findRequest(st, requestId)
  if (!found) return // stale
  const { t, r } = found
  r.state = 'declined'
  r.note = note
  if ((t.status !== 'blocked' && t.status !== 'waiting') || st.s.feature.live?.taskId === t.id) return
  if (t.requested!.some((x) => x.state === 'pending')) return // it still waits on another request
  t.status = 'needs_you'
  t.ready = undefined
  t.needsYou = declinedNeed(r)
}

function onRequestTargetCreated(st: Step, requestId: string, featureId: string): undefined {
  const found = findRequest(st, requestId)
  if (found?.r.state === 'pending') found.r.featureId = featureId
}

/**
 * The person answered a card (the runner has done its part: `tasks` is the validated result of what was accepted).
 * A done feature that gained tasks reopens.
 */
function onAskAnswered(st: Step, askId: string, accept: boolean, tasks: Task[] | undefined, seq: number | undefined): string | undefined {
  const f = st.s.feature
  const ask = f.asks?.find((k) => k.id === askId)
  if (!ask) return CARD_GONE
  f.asks = f.asks!.filter((k) => k.id !== askId)
  if (!accept) {
    if (ask.kind === 'new_feature') onRequestDeclined(st, ask.requestId, NO_NEW_FEATURE)
    return
  }
  const before = st.s.tasks.length
  applyTasks(st, tasks, seq)
  if (ask.kind === 'apply_calls') {
    recordCalls(st, ask.calls, ask.messageIds, ask.sessionId)
    tellLive(st, ask.tellRunning)
  }
  if (f.phase === 'done' && st.s.tasks.length > before) {
    f.phase = 'running'
    if (!f.paused) next(st)
  } else {
    recheck(st, ['blocked', 'waiting'])
  }
}

function withdrawAsks(st: Step, askIds: string[]): undefined {
  const f = st.s.feature
  if (f.asks) f.asks = f.asks.filter((k) => !askIds.includes(k.id))
}
