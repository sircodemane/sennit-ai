import type { ToolResult } from '../claude/connection.ts'
import {
  ROLE_OF, type Feature, type FeatureAction, type NeedsYou, type NeedsYouReason, type ReviewIssue, type ReviewRecord,
  type SessionKind, type Task, type WorkflowGates, type WorkflowRole, type WorktreeInfo,
} from '../../shared/workflow.ts'

export type MachineState = { feature: Feature; tasks: Task[] }
/** Read by the runner just before the event is applied. `head` and `clean` are set once the feature has a worktree. */
export type Ctx = { now: string; gates: WorkflowGates; head?: string; clean?: boolean }
export type MachineAction = Exclude<FeatureAction, { type: 'set_tasks' }>
export type MachineEvent =
  | { type: 'action'; action: MachineAction }
  | { type: 'session_started'; sessionId: string }
  | { type: 'session_failed'; sessionId?: string; error: string } // no sessionId: the create itself failed
  | { type: 'turn_ended'; sessionId: string }
  | { type: 'spec_saved'; sessionId: string; version: number }
  | { type: 'tasks_saved'; sessionId: string; tasks: Task[] }
  | { type: 'task_finished'; sessionId: string; summary: string }
  | { type: 'review_reported'; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[] }
  | { type: 'worktree_ready'; worktree: WorktreeInfo; setupCommand?: string }
  | { type: 'setup_finished'; ok: boolean; output: string }
  | { type: 'prepare_failed'; error: string }
  | { type: 'restarted' }
export type Effect =
  | { kind: 'start_session'; session: SessionKind; taskId?: string }
  | { kind: 'send'; sessionId: string; text: string }
  | { kind: 'interrupt'; sessionId: string }
  | { kind: 'prepare' } // create the worktree (or reuse feature.worktree), copy includes, then setup
  | { kind: 'run_setup' }
  | { kind: 'write_review'; taskId: string; review: ReviewRecord }
/** `error`: the action is refused (nothing changed). `reply`: what a tool call returns to Claude. */
export type StepResult = { state: MachineState; effects: Effect[]; reply?: ToolResult; error?: string }

export const RESUME_TEXT = 'Sennit paused you; carry on with the task.'
export const NOT_LIVE = 'This session is no longer the active one for this step in Sennit. Stop here.'
export const STOPPED_DETAIL = 'Claude stopped without finishing'
const NOT_IMPLEMENTED = 'Not implemented yet'
const SETUP_TAIL_LINES = 20

const TOOL_OF: Record<WorkflowRole, string> = {
  requirements: 'save_spec', planning: 'save_tasks', implementer: 'finish_task', reviewer: 'report_review',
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
  if (st.reply && !st.reply.ok) return { state: structuredClone(state), effects: [], reply: st.reply }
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
    case 'tasks_saved': return onTasksSaved(st, e.sessionId, e.tasks)
    case 'task_finished': return onTaskFinished(st, e.sessionId)
    case 'review_reported': return onReviewReported(st, e.sessionId)
    case 'worktree_ready': return onWorktreeReady(st, e.worktree, e.setupCommand)
    case 'setup_finished': return onSetupFinished(st, e.ok, e.output)
    case 'prepare_failed': return onPrepareFailed(st, e.error)
    case 'restarted': return onRestarted(st)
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
    case 'approve': case 'request_changes': case 'skip': return NOT_IMPLEMENTED
  }
}

const wrongPhase = (st: Step, action: MachineAction['type']): string =>
  `${action} isn't possible while the feature is ${st.s.feature.phase}.`

// ---- shared steps ----

/** Starts a fresh session of `kind`, or queues it to start on resume when the feature is paused. */
function begin(st: Step, kind: SessionKind, taskId?: string): void {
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
  st.effects.push({ kind: 'start_session', session: kind, ...(taskId !== undefined ? { taskId } : {}) })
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

/** Stub that Task 7 replaces: starts the first waiting task's implementer, or finishes the feature. */
function next(st: Step): void {
  const t = [...st.s.tasks].sort((a, b) => a.order - b.order).find((x) => x.status === 'waiting')
  if (!t) {
    st.s.feature.phase = 'done'
    return
  }
  t.status = 'implementing'
  if (t.startCommit === undefined && st.ctx.head !== undefined) t.startCommit = st.ctx.head
  begin(st, 'implementer', t.id)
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

function onTasksSaved(st: Step, sessionId: string, tasks: Task[]): undefined {
  const f = st.s.feature
  if (notLive(st, sessionId) || f.phase !== 'planning' || f.live!.kind !== 'planning') {
    st.reply = { ok: false, error: NOT_LIVE }
    return
  }
  accept(st)
  st.s.tasks = tasks
  f.tasksEdited = false
  endLive(st)
  if (st.ctx.gates.planReview === 'auto') {
    f.phase = 'preparing'
    st.effects.push({ kind: 'prepare' })
  } else {
    f.phase = 'plan_review'
  }
  st.reply = { ok: true, text: `Saved ${tasks.length} tasks. Stop here.` }
}

function onTaskFinished(st: Step, sessionId: string): string | undefined {
  if (notLive(st, sessionId)) return
  return NOT_IMPLEMENTED
}

function onReviewReported(st: Step, sessionId: string): string | undefined {
  if (notLive(st, sessionId)) return
  return NOT_IMPLEMENTED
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
  if (!isLive || live.kind === 'requirements' || liveNeed(st)) return
  needYou(st, 'session_failed', error, live.kind)
  if (f.paused) f.paused.resume = { kind: 'none' }
}

function onTurnEnded(st: Step, sessionId: string): undefined {
  const f = st.s.feature
  const live = f.live
  if (!live || live.sessionId !== sessionId || live.toolCalled || f.paused || live.kind === 'requirements' || liveNeed(st)) return
  needYou(st, 'stopped_without_finishing', STOPPED_DETAIL, live.kind)
}

// ---- preparing events ----

function onWorktreeReady(st: Step, worktree: WorktreeInfo, setupCommand: string | undefined): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing') return
  f.worktree = worktree
  if (setupCommand) {
    f.setup = { status: 'running', command: setupCommand, output: '' }
    st.effects.push({ kind: 'run_setup' })
  } else {
    f.phase = 'running'
    next(st)
  }
}

function onSetupFinished(st: Step, ok: boolean, output: string): undefined {
  const f = st.s.feature
  if (f.phase !== 'preparing' || !f.setup) return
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

function onRestarted(st: Step): undefined {
  const f = st.s.feature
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
    f.blocked ??= { reason: 'setup_failed', detail: 'Sennit restarted while preparing the worktree.', retry: 'prepare' }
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
  }
}

function retry(st: Step, taskId: string | undefined): string | undefined {
  const f = st.s.feature
  if (taskId !== undefined) return NOT_IMPLEMENTED
  const blocked = f.blocked
  if (f.phase === 'preparing' && blocked) {
    f.blocked = undefined
    if (blocked.retry === 'setup') {
      if (f.setup) f.setup = { status: 'running', command: f.setup.command, output: '' }
      st.effects.push({ kind: 'run_setup' })
    } else {
      st.effects.push({ kind: 'prepare' }) // the following worktree_ready resets setup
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

function nudge(st: Step): string | undefined {
  const live = st.s.feature.live
  if (!live?.sessionId || liveNeed(st)?.reason !== 'stopped_without_finishing') return 'Nothing to nudge.'
  st.effects.push({ kind: 'send', sessionId: live.sessionId, text: nudgeText(live.kind) })
}
