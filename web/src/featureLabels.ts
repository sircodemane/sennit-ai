import { REASON_LABEL, TASK_STATUS_LABEL, currentTask, featureAttention, taskNumber } from '../../shared/workflow.ts'
import type {
  Ask, AbsorbChangesGate, TaskRequestsGate, Attention, FeaturePhase, FeatureView, DependencyStartGate, PlanReviewGate, PushBackGate, SessionWorkflowTag, StreamMessage, Task, TaskReviewGate, TaskSession,
} from '../../shared/workflow.ts'
import type { SessionState, SessionSummary } from '../../shared/types.ts'

export const TASK_REVIEW_LABEL: Record<TaskReviewGate, string> = {
  off: 'No review', agent: 'Agent only', human: 'You only', agent_then_human: 'Agent, then you',
}
export const PLAN_REVIEW_LABEL: Record<PlanReviewGate, string> = { ask: 'Ask me', auto: 'Go straight on' }

export const PUSH_BACK_LABEL: Record<PushBackGate, string> = { auto: 'Automatically', ask: 'Ask me first', off: 'Never' }

export const DEPENDENCY_START_LABEL: Record<DependencyStartGate, string> = { auto: 'Start on its own', ask: 'Ask me' }

export const ABSORB_CHANGES_LABEL: Record<AbsorbChangesGate, string> = { auto: 'Apply small changes on their own', ask: 'Ask me' }
export const TASK_REQUESTS_LABEL: Record<TaskRequestsGate, string> = { auto: 'Add small, in-scope ones on their own', ask: 'Ask me' }

/** The headline of an ask card. */
/**
 * `who`: what to call the other side (see otherName): the feature a task request came from, or an escalation's senders
 * (see escalationSenders). The stored titles otherwise.
 */
export function askTitle(_f: FeatureView, ask: Ask, who?: string): string {
  switch (ask.kind) {
    case 'task_request': return `Task requested by ${who ?? ask.from.title}`
    case 'escalation': return `${who ?? ask.senders.join(', ')} changed something this relies on`
    case 'apply_calls': { const n = ask.calls.length; return `${n} small change${n === 1 ? '' : 's'} to apply` }
    case 'new_feature': return `No feature in ${ask.projectName} for a request`
  }
}

export const STAGES = ['Requirements', 'Planning', 'Running', 'Testing', 'Finalize']

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)

export { TASK_STATUS_LABEL, REASON_LABEL, taskNumber, currentTask }

export function featureDot(f: FeatureView, sessions: Record<string, SessionSummary>): SessionState | 'waiting' {
  if (featureAttention(f)) return 'needs_you'
  if (f.paused || f.phase === 'done') return 'idle'
  const t = currentTask(f)
  if (f.phase === 'running' && !f.live && t && ((t.status === 'blocked' && !t.ready) || t.parked)) return 'waiting'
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
  else if (tag.kind === 'assessor') text = 'Assessment'
  else {
    const t = f.tasks.find((x) => x.id === tag.taskId)
    text = `Task ${taskNumber(f, tag.taskId)} · ${t?.title ?? ''} · ${tag.kind}`
  }
  return live ? `${text} (live)` : text
}

export type InboxCard = { feature: FeatureView; attention: Attention }

const CARD_RANK: Record<Attention['kind'], number> = { needs_you: 0, plan_review: 0, task_review: 0, ask: 1, start_ready: 2, push: 3 }

/** The cards waiting on you: one per feature's attention (asks aside) and one per ask; by rank, then oldest first. */
export function featureCards(features: Record<string, FeatureView>): InboxCard[] {
  const cards: { card: InboxCard; at: number }[] = []
  for (const feature of Object.values(features)) {
    const attention = featureAttention({ ...feature, asks: [] })
    if (attention) cards.push({ card: { feature, attention }, at: Date.parse(feature.updatedAt) })
    for (const ask of feature.asks ?? []) cards.push({ card: { feature, attention: { kind: 'ask', askId: ask.id } }, at: Date.parse(ask.at) })
  }
  return cards.sort((a, b) => CARD_RANK[a.card.attention.kind] - CARD_RANK[b.card.attention.kind] || a.at - b.at).map((c) => c.card)
}

/** An inbound message, for the person (no ids). `from`: what to call its sender (see otherName); its stored title otherwise. */
export function inboundLine(m: StreamMessage, from: string = m.from.title): string {
  const b = m.body
  const quoted = (xs: string[]): string => xs.map((x) => `"${x}"`).join(', ')
  switch (b.kind) {
    case 'approved': return `${from} approved "${b.taskTitle}"`
    case 'plan_changed': {
      const parts = [
        b.added.length ? `added ${quoted(b.added)}` : '',
        b.removed.length ? `removed ${quoted(b.removed)}` : '',
        b.edited.length ? `edited ${quoted(b.edited)}` : '',
      ].filter(Boolean)
      if (parts.length) return `${from} changed its plan: ${parts.join('; ')}`
      return b.specVersion !== undefined ? `${from} saved a new spec` : `${from} changed its plan`
    }
    case 'announce': return `${from}: ${b.summary}`
    case 'task_request': return `${from} asks for "${b.task.title}"`
    case 'overlap': return `${from} changed files this plan touches: ${b.files.join(', ')}`
  }
}

export function originLine(origin: SessionWorkflowTag, f: FeatureView | undefined): string {
  if (!f) return 'A deleted feature'
  if (origin.kind === 'assessor') return `${f.title} · assessment`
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
