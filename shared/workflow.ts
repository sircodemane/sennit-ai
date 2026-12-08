export type WorkflowRole = 'requirements' | 'planning' | 'implementer' | 'reviewer'
export type SessionKind = 'requirements' | 'planning' | 'implementer' | 'fixer' | 'reviewer'
export const ROLE_OF: Record<SessionKind, WorkflowRole> = {
  requirements: 'requirements', planning: 'planning', implementer: 'implementer', fixer: 'implementer', reviewer: 'reviewer',
}
export type SessionWorkflowTag = { featureId: string; taskId?: string; role: WorkflowRole; kind: SessionKind }

export type PlanReviewGate = 'ask' | 'auto'
export type TaskReviewGate = 'off' | 'agent' | 'human' | 'agent_then_human'
export type WorkflowGates = { planReview: PlanReviewGate; taskReview: TaskReviewGate }
export const DEFAULT_WORKFLOW_GATES: WorkflowGates = { planReview: 'ask', taskReview: 'agent_then_human' }
export type ProjectWorkflowSettings = { gates?: Partial<WorkflowGates>; setupCommand?: string }
export type WorkflowSettings = { gates: WorkflowGates; projects: Record<string, ProjectWorkflowSettings> }

export function workflowGatesFor(s: WorkflowSettings, projectId: string): WorkflowGates {
  const over = s.projects[projectId]?.gates ?? {}
  return {
    planReview: over.planReview ?? s.gates.planReview,
    taskReview: over.taskReview ?? s.gates.taskReview,
  }
}

export function setupCommandFor(s: WorkflowSettings, projectId: string): string | undefined {
  const c = s.projects[projectId]?.setupCommand?.trim()
  return c ? c : undefined
}

export type FeaturePhase = 'requirements' | 'planning' | 'plan_review' | 'preparing' | 'running' | 'done'
export type TaskStatus = 'waiting' | 'implementing' | 'agent_review' | 'fixing' | 'your_review' | 'approved' | 'skipped' | 'needs_you'
export type NeedsYouReason = 'review_limit' | 'nothing_committed' | 'session_failed' | 'stopped_without_finishing' | 'setup_failed'
/** `retry` is what Retry starts: a fresh session of that kind, or the prepare / setup step again. */
export type NeedsYou = { reason: NeedsYouReason; detail: string; retry: SessionKind | 'prepare' | 'setup' }

export type ReviewIssue = { file: string; problem: string; severity: 'important' | 'minor' }
export type ReviewRecord = { pass: number; round: number; sessionId: string; result: 'clean' | 'issues'; issues: ReviewIssue[]; at: string }
export type ReviewSummary = { pass: number; round: number; result: 'clean' | 'issues'; important: number; minor: number; file: string }
export type TaskSession = { sessionId: string; kind: 'implementer' | 'fixer' | 'reviewer'; pass: number; round: number; startHead: string; at: string }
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
}
/** The session the feature is waiting on. `sessionId` is unset between the start effect and `session_started`. */
export type LiveSession = { kind: SessionKind; taskId?: string; sessionId?: string; startHead?: string; toolCalled: boolean; followUpSent: boolean }
export type Paused = { resume: { kind: 'message'; sessionId: string } | { kind: 'start'; session: SessionKind; taskId?: string } | { kind: 'none' } }
export type WorktreeInfo = { branch: string; path: string; sessionCwd: string; baseCommit: string }
export type SetupRecord = { status: 'running' | 'ok' | 'failed'; command: string; output: string }
export type Feature = {
  id: string; projectId: string; title: string; slug: string; createdAt: string; updatedAt: string
  phase: FeaturePhase; specVersion: number; tasksEdited: boolean
  requirementsSessionId?: string; planningSessionIds: string[]
  live?: LiveSession; paused?: Paused; blocked?: NeedsYou
  worktree?: WorktreeInfo; setup?: SetupRecord
}
export type FeatureView = Feature & { tasks: Task[]; gates: WorkflowGates }
export type TaskEdit = { id?: string; title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas?: string[]; dependsOn?: string[] }
export type FeatureAction =
  | { type: 'plan_it' } | { type: 'replan'; confirmReplace?: boolean } | { type: 'back_to_requirements' } | { type: 'start' }
  | { type: 'pause' } | { type: 'resume' } | { type: 'retry'; taskId?: string } | { type: 'continue_anyway' } | { type: 'nudge' }
  | { type: 'approve'; taskId: string } | { type: 'request_changes'; taskId: string; note: string } | { type: 'skip'; taskId: string }
  | { type: 'set_tasks'; tasks: TaskEdit[] }
export type Attention = { kind: 'plan_review' | 'task_review' | 'needs_you'; taskId?: string; reason?: NeedsYouReason }

/** What the feature is waiting on you for, if anything. A paused feature still reports it. */
export function featureAttention(f: FeatureView): Attention | undefined {
  if (f.blocked) return { kind: 'needs_you', reason: f.blocked.reason }
  if (f.phase === 'plan_review') return { kind: 'plan_review' }
  const tasks = [...f.tasks].sort((a, b) => a.order - b.order)
  const stuck = tasks.find((t) => t.status === 'needs_you')
  if (stuck) return { kind: 'needs_you', taskId: stuck.id, reason: stuck.needsYou?.reason }
  const review = tasks.find((t) => t.status === 'your_review')
  if (review) return { kind: 'task_review', taskId: review.id }
  return undefined
}

export type DiffLine = { kind: '+' | '-' | ' '; text: string }
export type DiffFile = { path: string; oldPath?: string; status: 'added' | 'deleted' | 'modified' | 'renamed'; added: number; removed: number; binary: boolean; tooLarge: boolean; hunks: { header: string; lines: DiffLine[] }[] }
