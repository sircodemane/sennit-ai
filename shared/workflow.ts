export type WorkflowRole = 'requirements' | 'planning' | 'implementer' | 'reviewer' | 'assessor'
export type SessionKind = 'requirements' | 'planning' | 'implementer' | 'fixer' | 'reviewer' | 'assessor'
export const ROLE_OF: Record<SessionKind, WorkflowRole> = {
  requirements: 'requirements', planning: 'planning', implementer: 'implementer', fixer: 'implementer', reviewer: 'reviewer', assessor: 'assessor',
}
export type SessionWorkflowTag = { featureId: string; taskId?: string; role: WorkflowRole; kind: SessionKind }

export type PlanReviewGate = 'ask' | 'auto'
export type TaskReviewGate = 'off' | 'agent' | 'human' | 'agent_then_human'
export type PushBackGate = 'auto' | 'ask' | 'off'
export type DependencyStartGate = 'auto' | 'ask'
export type AbsorbChangesGate = 'auto' | 'ask'
export type TaskRequestsGate = 'auto' | 'ask'
export type WorkflowGates = {
  planReview: PlanReviewGate; taskReview: TaskReviewGate; pushBack: PushBackGate; dependencyStart: DependencyStartGate
  absorbChanges: AbsorbChangesGate; taskRequests: TaskRequestsGate
}
export const DEFAULT_WORKFLOW_GATES: WorkflowGates = {
  planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask',
}
export type ProjectWorkflowSettings = { gates?: Partial<WorkflowGates>; setupCommand?: string }
export type WorkflowSettings = { gates: WorkflowGates; projects: Record<string, ProjectWorkflowSettings> }

export function workflowGatesFor(s: WorkflowSettings, projectId: string): WorkflowGates {
  const over = s.projects[projectId]?.gates ?? {}
  return {
    planReview: over.planReview ?? s.gates.planReview,
    taskReview: over.taskReview ?? s.gates.taskReview,
    pushBack: over.pushBack ?? s.gates.pushBack,
    dependencyStart: over.dependencyStart ?? s.gates.dependencyStart,
    absorbChanges: over.absorbChanges ?? s.gates.absorbChanges,
    taskRequests: over.taskRequests ?? s.gates.taskRequests,
  }
}

export function setupCommandFor(s: WorkflowSettings, projectId: string): string | undefined {
  const c = s.projects[projectId]?.setupCommand?.trim()
  return c ? c : undefined
}

export type FeaturePhase = 'requirements' | 'planning' | 'plan_review' | 'preparing' | 'running' | 'done'
export type TaskStatus = 'waiting' | 'implementing' | 'agent_review' | 'fixing' | 'your_review' | 'approved' | 'skipped' | 'needs_you' | 'blocked'
export type NeedsYouReason =
  | 'review_limit' | 'nothing_committed' | 'session_failed' | 'stopped_without_finishing' | 'setup_failed' | 'git_identity_missing' | 'started_in_worktree'
  | 'dependency_lost' | 'stack_conflict' | 'link_failed' | 'local_link_committed'
  | 'assessor_failed' | 'request_declined'
/**
 * `retry` is what Retry starts: a fresh session of that kind, or the prepare / setup step again.
 * `declined`: for request_declined, the request, so the web can name the feature that declined it (see otherName);
 * `detail` keeps the line with the title baked in, and is all a need saved before `declined` existed has.
 */
export type NeedsYou = {
  reason: NeedsYouReason; detail: string; retry: SessionKind | 'prepare' | 'setup' | 'link'
  declined?: { featureId?: string; targetTitle: string; title: string; note: string }
}

export type ReviewIssue = { file: string; problem: string; severity: 'important' | 'minor' }
export type ReviewRecord = { pass: number; round: number; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[]; at: string }
export type ReviewSummary = { pass: number; round: number; result: 'clean' | 'issues'; important: number; minor: number; file: string }
export type TaskSession = { sessionId: string; kind: 'implementer' | 'fixer' | 'reviewer'; pass: number; round: number; startHead: string; at: string }
/** A dependency made available in this clone. `path`: the snapshot folder. `submodule`: the submodule path in this clone, when the upstream repo is one. */
export type TaskLink = { ref: string; mode: 'snapshot' | 'stack'; commit: string; upstreamTitle: string; upstreamBranch: string; path?: string; submodule?: string }
/**
 * One thing landing the feature's branch needs, worded by the web. `snapshot` names the upstream feature by id (see
 * otherName), its title for when that feature is gone.
 */
export type LandingNote =
  | { kind: 'stack'; branch: string }
  | { kind: 'snapshot'; featureId?: string; title: string; branch: string }
  | { kind: 'submodule'; submodule: string; commit: string; branch: string }
export type Task = {
  id: string; order: number; title: string; now: string; want: string; doneWhen: string; testFirst?: string
  areas: string[]; dependsOn: string[]
  status: TaskStatus; needsYou?: NeedsYou
  startCommit?: string; endCommit?: string
  /** Human review passes (1 at the start; +1 per Request changes). Agent review rounds within this pass. */
  pass: number; round: number
  /**
   * The round the review limit counts from: Retry after the limit (or a failed reviewer) sets it to `round`, so rounds
   * keep going up within a pass and no review record is overwritten. Missing in tasks saved before it existed: read as 0.
   */
  roundBase: number
  sessions: TaskSession[]; reviews: ReviewSummary[]
  summary?: string; note?: string
  links?: TaskLink[]
  /** Blocked, dependencies met, waiting on the `ask` gate. */
  ready?: true
  /**
   * finish_task parks the task instead of sending it to review; it resumes in a session of this kind. Tasks saved
   * before the kind was kept had `true`, which the store reads as `implementer`.
   */
  parked?: 'implementer' | 'fixer'
  /** Tasks this one asked other features for. */
  requested?: PendingRequest[]
  /** Set when another feature asked for this task. */
  requestedBy?: { featureId: string; taskId: string; title: string }
}
export type ProposedTask = { title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas: string[] }
export type MessageBody =
  | { kind: 'approved'; taskId: string; taskTitle: string; summary: string; files: string[] }
  | { kind: 'plan_changed'; added: string[]; removed: string[]; edited: string[]; specVersion?: number }
  | { kind: 'announce'; taskId?: string; summary: string }
  | { kind: 'task_request'; requestId: string; fromTaskId: string; task: ProposedTask; why: string }
  | { kind: 'overlap'; taskId: string; taskTitle: string; files: string[]; matches: string[] }
/** `trail`: the feature ids whose changes led to this message within one chain, sender last. */
export type StreamMessage = { id: number; at: string; from: { featureId: string; title: string; lane?: string }; trail: string[]; body: MessageBody }
export type CallMade = { id: string; text: string; taskId?: string; messageIds: number[]; sessionId: string; at: string }
export type TaskPatch = { id: string } & Partial<Omit<TaskEdit, 'id'>>
export type TaskRequestAsk = {
  id: string; at: string; kind: 'task_request'; messageId: number; requestId: string
  from: { featureId: string; taskId: string; title: string }; task: ProposedTask; why: string; size?: 'small' | 'changes_plan'; sizeNote?: string
  /** Where the task would go when the card was posted (1-based), and why when that is not last. Unset before a saved plan. */
  placement?: { position: number; reason?: string }
}
/**
 * `from`: the features whose messages led to it, for the web to name (see otherName). `senders`: their titles, all an
 * escalation saved before `from` existed has.
 */
export type EscalationAsk = {
  id: string; at: string; kind: 'escalation'; messageIds: number[]; senders: string[]; from?: { featureId: string; title: string }[]
  sessionId: string; reasoning: string; suggestion: string; edits: TaskPatch[]
}
export type ApplyCallsAsk = {
  id: string; at: string; kind: 'apply_calls'; messageIds: number[]; sessionId: string; calls: { text: string; taskId?: string }[]; edits: TaskPatch[]; tellRunning?: string
}
export type NewFeatureAsk = {
  id: string; at: string; kind: 'new_feature'; requestId: string; taskId: string; projectId: string; projectName: string; task: ProposedTask; why: string
}
export type Ask = TaskRequestAsk | EscalationAsk | ApplyCallsAsk | NewFeatureAsk
export type AssessorRun = { id: string; status: 'starting' | 'running' | 'failed'; sessionId?: string; messageIds: number[]; toolCalled: boolean; error?: string }
export type PendingRequest = { id: string; projectId: string; featureId?: string; targetTitle: string; title: string; state: 'pending' | 'declined'; note?: string }
/** The session the feature is waiting on. `sessionId` is unset between the start effect and `session_started`. */
export type LiveSession = { kind: SessionKind; taskId?: string; sessionId?: string; startHead?: string; toolCalled: boolean; followUpSent: boolean }
export type Paused = { resume: { kind: 'message'; sessionId: string } | { kind: 'start'; session: SessionKind; taskId?: string } | { kind: 'none' } }
export type CloneInfo = { branch: string; path: string; sessionCwd: string; baseCommit: string }
/** `target`: the commit that should be in the checkout. `pushed`: the last commit pushed successfully. `error`: the last push failure in plain words, cleared when a push succeeds or is retried. */
export type PushState = { target?: string; pushed?: string; error?: string }
export type SetupRecord = { status: 'running' | 'ok' | 'failed'; command: string; output: string }
export type Feature = {
  id: string; projectId: string; title: string; slug: string; createdAt: string; updatedAt: string
  phase: FeaturePhase; specVersion: number; tasksEdited: boolean
  requirementsSessionId?: string; planningSessionIds: string[]
  live?: LiveSession; paused?: Paused; blocked?: NeedsYou
  clone?: CloneInfo; push?: PushState; setup?: SetupRecord
  /** Only on features started before clones; never written. */
  worktree?: CloneInfo
  /** The last task number used; missing = the highest `t<n>` among the tasks. */
  taskSeq?: number
  /** The task id whose link effect is running. */
  linking?: string
  asks?: Ask[]
  calls?: CallMade[]
  assessor?: AssessorRun
  assessorSessionIds?: string[]
  /**
   * Started to do a task another feature asked for: once its plan is saved, the requester's task waits on the plan's
   * last task, and this is cleared.
   */
  fromRequest?: { requestId: string; featureId: string; taskId: string; title: string }
}
/** `inbound`: messages for this feature not yet delivered into a session. */
export type FeatureView = Feature & { tasks: Task[]; gates: WorkflowGates; landing: LandingNote[]; inbound: StreamMessage[] }
export type TaskEdit = { id?: string; title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas?: string[]; dependsOn?: string[] }
export type FeatureAction =
  | { type: 'plan_it' } | { type: 'replan'; confirmReplace?: boolean } | { type: 'back_to_requirements' } | { type: 'start' }
  | { type: 'pause' } | { type: 'resume' } | { type: 'retry'; taskId?: string } | { type: 'dismiss_assessor' } | { type: 'continue_anyway' } | { type: 'nudge' }
  | { type: 'approve'; taskId: string } | { type: 'request_changes'; taskId: string; note: string } | { type: 'skip'; taskId: string } | { type: 'push' }
  | { type: 'set_tasks'; tasks: TaskEdit[]; confirmRemove?: boolean }
  | { type: 'start_task'; taskId: string } | { type: 'remove_dependency'; taskId: string; ref: string }
  | { type: 'answer_ask'; askId: string; answer: 'accept' | 'decline'; note?: string; task?: ProposedTask }
export type Attention = { kind: 'plan_review' | 'task_review' | 'needs_you' | 'start_ready' | 'push' | 'ask'; taskId?: string; reason?: NeedsYouReason; askId?: string }

/** What the feature is waiting on you for, if anything. A paused feature still reports it. */
export function featureAttention(f: FeatureView): Attention | undefined {
  if (f.blocked) return { kind: 'needs_you', reason: f.blocked.reason }
  if (f.assessor?.status === 'failed') return { kind: 'needs_you', reason: 'assessor_failed' }
  if (f.phase === 'plan_review') return { kind: 'plan_review' }
  const tasks = [...f.tasks].sort((a, b) => a.order - b.order)
  const stuck = tasks.find((t) => t.status === 'needs_you')
  if (stuck) return { kind: 'needs_you', taskId: stuck.id, reason: stuck.needsYou?.reason }
  const review = tasks.find((t) => t.status === 'your_review')
  if (review) return { kind: 'task_review', taskId: review.id }
  const ask = f.asks?.[0]
  if (ask) return { kind: 'ask', askId: ask.id }
  const ready = tasks.find((t) => t.ready)
  if (ready) return { kind: 'start_ready', taskId: ready.id }
  if (pushPending(f) && (f.push?.error !== undefined || f.gates.pushBack === 'ask')) return { kind: 'push' }
  return undefined
}

/** A qualified ref names a task in another feature: `<featureId>/<taskId>`. */
export const isExternalRef = (ref: string): boolean => ref.includes('/')
export const formatRef = (featureId: string, taskId: string): string => `${featureId}/${taskId}`
export function parseRef(ref: string): { featureId: string; taskId: string } | undefined {
  const parts = ref.split('/')
  return parts.length === 2 && parts[0] !== '' && parts[1] !== '' ? { featureId: parts[0], taskId: parts[1] } : undefined
}

/** A commit is waiting to go to the person's checkout. */
export function pushPending(f: Feature): boolean {
  return f.push?.target !== undefined && f.push.target !== f.push.pushed
}

export type DiffLine = { kind: '+' | '-' | ' '; text: string }
export type DiffFile = { path: string; oldPath?: string; status: 'added' | 'deleted' | 'modified' | 'renamed'; added: number; removed: number; binary: boolean; tooLarge: boolean; hunks: { header: string; lines: DiffLine[] }[] }

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  waiting: 'waiting', implementing: 'implementing', agent_review: 'agent review', fixing: 'fixing',
  your_review: 'your review', approved: 'approved', skipped: 'skipped', needs_you: 'needs you', blocked: 'blocked',
}

export const REASON_LABEL: Record<NeedsYouReason, string> = {
  review_limit: 'review limit reached', nothing_committed: 'nothing committed', session_failed: 'session failed',
  stopped_without_finishing: 'stopped without finishing', setup_failed: 'setup failed', git_identity_missing: 'git name and email missing',
  started_in_worktree: 'started in a worktree',
  dependency_lost: 'dependency lost', stack_conflict: 'merge conflict', link_failed: 'linking failed',
  local_link_committed: 'local link committed',
  assessor_failed: 'assessment failed', request_declined: 'request declined',
}

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)

/** A task's 1-based position in the list by order. */
export const taskNumber = (f: FeatureView, taskId: string | undefined): number => byOrder(f.tasks).findIndex((t) => t.id === taskId) + 1

export function currentTask(f: FeatureView): Task | undefined {
  return byOrder(f.tasks).find((t) => t.status !== 'approved' && t.status !== 'skipped')
}

/** Where the feature is, in the words of the sidebar line. */
export function featureProgress(f: FeatureView): string {
  if (f.blocked) return `needs you: ${REASON_LABEL[f.blocked.reason]}`
  const line = phaseProgress(f)
  return f.paused ? `paused · ${line}` : line
}

function phaseProgress(f: FeatureView): string {
  switch (f.phase) {
    case 'requirements': return 'requirements'
    case 'planning': return 'planning'
    case 'plan_review': return 'plan review'
    case 'preparing': return f.setup?.status === 'running' ? 'running setup' : 'preparing clone'
    case 'running': {
      const t = currentTask(f)
      return t ? `task ${taskNumber(f, t.id)}/${f.tasks.length} · ${TASK_STATUS_LABEL[t.status]}` : 'running'
    }
    case 'done':
      return f.tasks.some((t) => t.status === 'skipped') ? 'all tasks done' : `all ${f.tasks.length} tasks approved`
  }
}
