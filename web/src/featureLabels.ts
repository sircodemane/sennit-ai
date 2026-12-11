import { featureAttention } from '../../shared/workflow.ts'
import type {
  Attention, FeaturePhase, FeatureView, NeedsYouReason, DependencyStartGate, PlanReviewGate, PushBackGate, SessionWorkflowTag, Task, TaskReviewGate, TaskSession, TaskStatus,
} from '../../shared/workflow.ts'
import type { SessionState, SessionSummary } from '../../shared/types.ts'

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  waiting: 'waiting', implementing: 'implementing', agent_review: 'agent review', fixing: 'fixing',
  your_review: 'your review', approved: 'approved', skipped: 'skipped', needs_you: 'needs you', blocked: 'blocked',
}

export const REASON_LABEL: Record<NeedsYouReason, string> = {
  review_limit: 'review limit reached', nothing_committed: 'nothing committed', session_failed: 'session failed',
  stopped_without_finishing: 'stopped without finishing', setup_failed: 'setup failed',
  started_in_worktree: 'started in a worktree',
  dependency_lost: 'dependency lost', stack_conflict: 'merge conflict', link_failed: 'linking failed',
  local_link_committed: 'local link committed',
}

export const TASK_REVIEW_LABEL: Record<TaskReviewGate, string> = {
  off: 'No review', agent: 'Agent only', human: 'You only', agent_then_human: 'Agent, then you',
}
export const PLAN_REVIEW_LABEL: Record<PlanReviewGate, string> = { ask: 'Ask me', auto: 'Go straight on' }

export const PUSH_BACK_LABEL: Record<PushBackGate, string> = { auto: 'Automatically', ask: 'Ask me first', off: 'Never' }

export const DEPENDENCY_START_LABEL: Record<DependencyStartGate, string> = { auto: 'Start on its own', ask: 'Ask me' }

export const STAGES = ['Requirements', 'Planning', 'Running', 'Testing', 'Finalize']

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)

/** A task's 1-based position in the list by order. */
export const taskNumber = (f: FeatureView, taskId: string | undefined): number => byOrder(f.tasks).findIndex((t) => t.id === taskId) + 1

export function currentTask(f: FeatureView): Task | undefined {
  return byOrder(f.tasks).find((t) => t.status !== 'approved' && t.status !== 'skipped')
}

export function featureLine(f: FeatureView): string {
  if (f.blocked) return `needs you: ${REASON_LABEL[f.blocked.reason]}`
  const line = phaseLine(f)
  return f.paused ? `paused · ${line}` : line
}

function phaseLine(f: FeatureView): string {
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

export function featureDot(f: FeatureView, sessions: Record<string, SessionSummary>): SessionState {
  if (featureAttention(f)) return 'needs_you'
  if (f.paused || f.phase === 'done') return 'idle'
  const state = f.live?.sessionId ? sessions[f.live.sessionId]?.state : undefined
  return state === 'working' || state === 'starting' ? state : 'idle'
}

export function stageIndex(phase: FeaturePhase): 0 | 1 | 2 {
  if (phase === 'requirements') return 0
  if (phase === 'planning' || phase === 'plan_review') return 1
  return 2
}

export function reviewLine(t: Task): string | undefined {
  const rs = t.reviews.filter((r) => r.pass === t.pass)
  const last = rs[rs.length - 1]
  if (!last) return undefined
  if (last.result === 'issues') return `Agent review: ${last.important} important, ${last.minor} minor`
  const fixes = rs.slice(0, -1).filter((r) => r.result === 'issues' && r.important > 0).length
  const after = fixes === 0 ? '' : fixes === 1 ? ' after 1 fix' : ` after ${fixes} fixes`
  const minor = last.minor > 0 ? ` (${last.minor} minor noted)` : ''
  return `Agent review: clean${after}${minor}`
}

export function sessionLinkLabel(s: TaskSession): string {
  const base = s.kind === 'implementer' ? 'implementer' : s.kind === 'fixer' ? `fixer ${s.round}` : `review ${s.round}`
  return s.pass > 1 ? `pass ${s.pass} · ${base}` : base
}

export function sessionHeading(f: FeatureView, tag: SessionWorkflowTag | undefined, live: boolean): string {
  let text: string
  if (!tag) text = f.title
  else if (tag.kind === 'requirements') text = 'Requirements chat'
  else if (tag.kind === 'planning') text = 'Planning'
  else {
    const t = f.tasks.find((x) => x.id === tag.taskId)
    text = `Task ${taskNumber(f, tag.taskId)} · ${t?.title ?? ''} · ${tag.kind}`
  }
  return live ? `${text} (live)` : text
}

/** The features waiting on you, oldest first (like decisions). */
export function featureCards(features: Record<string, FeatureView>): { feature: FeatureView; attention: Attention }[] {
  const cards: { feature: FeatureView; attention: Attention }[] = []
  for (const feature of Object.values(features)) {
    const attention = featureAttention(feature)
    if (attention) cards.push({ feature, attention })
  }
  return cards.sort((a, b) => Date.parse(a.feature.updatedAt) - Date.parse(b.feature.updatedAt))
}

export function originLine(origin: SessionWorkflowTag, f: FeatureView | undefined): string {
  if (!f) return 'A deleted feature'
  if (origin.kind === 'requirements' || origin.kind === 'planning') return `${f.title} · ${origin.kind}`
  return `${f.title} · task ${taskNumber(f, origin.taskId)} · ${origin.kind}`
}

export function planMarkdown(tasks: Task[]): string {
  const sorted = byOrder(tasks)
  return sorted.map((t, i) => {
    const lines = [`## ${i + 1}. ${t.title}`, `**Now:** ${t.now}`, `**Want:** ${t.want}`, `**Done when:** ${t.doneWhen}`]
    if (t.testFirst) lines.push(`**Test first:** ${t.testFirst}`)
    if (t.areas.length) lines.push(`**Areas:** ${t.areas.map((a) => `\`${a}\``).join(', ')}`)
    const deps = t.dependsOn.map((id) => sorted.findIndex((x) => x.id === id) + 1).filter((n) => n > 0)
    if (deps.length) lines.push(`**Depends on:** ${deps.join(', ')}`)
    return lines.join('\n')
  }).join('\n\n')
}
