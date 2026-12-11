import { currentTask, featureProgress, isExternalRef, parseRef, taskNumber } from '../../shared/workflow.ts'
import type { EscalationAsk, FeatureView, LandingNote, NeedsYou, Task, TaskStatus } from '../../shared/workflow.ts'
import type { ProjectInfo } from '../../shared/types.ts'

export type Features = Record<string, FeatureView>

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)
const finished = (t: Task): boolean => t.status === 'approved' || t.status === 'skipped'

/** How another feature is named next to this one: its project's name, or its title inside the same project. */
export function otherName(self: FeatureView, other: FeatureView, projects: ProjectInfo[]): string {
  if (other.projectId === self.projectId) return other.title
  return projects.find((p) => p.id === other.projectId)?.name ?? other.title
}

/** otherName for a feature known by id, or `fallback` (the title the server kept) when it is not in the store. */
function nameById(self: FeatureView, featureId: string | undefined, fallback: string, features: Features, projects: ProjectInfo[]): string {
  const other = featureId !== undefined ? features[featureId] : undefined
  return other ? otherName(self, other, projects) : fallback
}

/** A landing note in words. */
export function landingLine(note: LandingNote, self: FeatureView, features: Features, projects: ProjectInfo[]): string {
  switch (note.kind) {
    case 'stack': return `Contains ${note.branch}; land after it.`
    case 'snapshot': {
      const name = nameById(self, note.featureId, note.title, features, projects)
      return `Uses ${name} work on ${note.branch}, not in a release yet. Land ${name} first.`
    }
    case 'submodule':
      return `The submodule ${note.submodule} may point at ${note.commit.slice(0, 7)}, which is only in Sennit's clone and your project folder's ${note.branch}.`
  }
}

/** Who an escalation came from, once each; an escalation saved before it kept ids shows the titles it kept. */
export function escalationSenders(ask: EscalationAsk, self: FeatureView, features: Features, projects: ProjectInfo[]): string[] {
  if (!ask.from) return ask.senders
  return [...new Set(ask.from.map((s) => nameById(self, s.featureId, s.title, features, projects)))]
}

/** What a needs-you state says; a declined request names the feature that declined it, a need saved before that its detail. */
export function needDetail(need: NeedsYou, self: FeatureView, features: Features, projects: ProjectInfo[]): string {
  const d = need.declined
  if (need.reason !== 'request_declined' || !d) return need.detail
  return `${nameById(self, d.featureId, d.targetTitle, features, projects)} declined "${d.title}": ${d.note}`
}

/** The feature a ref names, as the store has it; and its task's 1-based number there. */
export function refInfo(features: Features, ref: string): { feature?: FeatureView; task?: Task; n?: number } {
  const p = parseRef(ref)
  const feature = p ? features[p.featureId] : undefined
  if (!p || !feature) return {}
  const ordered = byOrder(feature.tasks)
  const i = ordered.findIndex((t) => t.id === p.taskId)
  return i < 0 ? { feature } : { feature, task: ordered[i], n: i + 1 }
}

const STATE_WORDS: Record<TaskStatus, string> = {
  waiting: "hasn't started", blocked: "hasn't started", implementing: 'is being built', fixing: 'is being built',
  agent_review: 'is in agent review', your_review: 'is in review', needs_you: 'needs you', skipped: 'was skipped', approved: 'is approved',
}

/** What a task waits on, in words, and the feature to open for it. */
export function waitLine(self: FeatureView, ref: string, features: Features, projects: ProjectInfo[]): { text: string; featureId?: string } {
  const { feature, task, n } = refInfo(features, ref)
  if (!feature) return { text: 'a deleted feature' }
  const name = otherName(self, feature, projects)
  if (!task) return { text: `${name} · a removed task`, featureId: feature.id }
  const state = feature.paused ? 'is paused' : STATE_WORDS[task.status]
  return { text: `${name} · task ${n}: ${task.title}, which ${state}`, featureId: feature.id }
}

/** The other features' tasks still waiting on this one, one line each. */
export function waitedOnBy(self: FeatureView, taskId: string, features: Features, projects: ProjectInfo[]): { key: string; text: string }[] {
  const ref = `${self.id}/${taskId}`
  const lines: { key: string; text: string }[] = []
  const others = Object.values(features).filter((f) => f.id !== self.id).sort((a, b) => a.title.localeCompare(b.title))
  for (const other of others) {
    const name = otherName(self, other, projects)
    // Two features of one other project share its name, so the feature's title tells them apart.
    const who = name === other.title ? name : `${name} · ${other.title}`
    for (const t of byOrder(other.tasks)) {
      if (!finished(t) && t.dependsOn.includes(ref)) lines.push({ key: `${other.id}/${t.id}`, text: `${who} · task ${taskNumber(other, t.id)} waits on this` })
    }
  }
  return lines
}

/** A pending request's target: the feature as the store has it, else the title the request recorded. */
function requestTarget(r: NonNullable<Task['requested']>[number], self: FeatureView, features: Features, projects: ProjectInfo[]): string {
  return nameById(self, r.featureId, r.targetTitle, features, projects)
}

/** What a task has asked other features for, and that it is parked until they answer. */
export function requestLines(task: Task, self: FeatureView, features: Features, projects: ProjectInfo[]): { key: string; text: string }[] {
  const lines = (task.requested ?? [])
    .filter((r) => r.state === 'pending')
    .map((r) => ({ key: r.id, text: `Asked ${requestTarget(r, self, features, projects)} for "${r.title}"; waiting for an answer` }))
  if (task.parked) lines.push({ key: 'parked', text: 'Finished for now; carries on when its request is done' })
  return lines
}

export type Connection = { featureId: string; label: string; waiting: boolean }

/** The feature's links to other features: what it waits on or uses (up), and what waits on it (down). */
export function connections(self: FeatureView, features: Features, projects: ProjectInfo[]): { up: Connection[]; down: Connection[] } {
  const upRefs = new Map<string, Task[]>()
  for (const t of byOrder(self.tasks)) {
    for (const ref of t.dependsOn) {
      if (!isExternalRef(ref)) continue
      const { feature, task } = refInfo(features, ref)
      if (!feature) continue
      const seen = upRefs.get(feature.id) ?? []
      // A ref to a task that is gone still counts as not met.
      seen.push(task ?? ({ status: 'waiting' } as Task))
      upRefs.set(feature.id, seen)
    }
  }
  const up: Connection[] = []
  for (const [id, tasks] of upRefs) {
    const feature = features[id]
    const name = otherName(self, feature, projects)
    const waiting = tasks.some((t) => t.status !== 'approved')
    const tail = name === feature.title ? name : `${name} · ${feature.title}`
    up.push({ featureId: id, label: `← ${waiting ? 'waits on' : 'uses'} ${tail}`, waiting })
  }

  const own = new Set(self.tasks.map((t) => `${self.id}/${t.id}`))
  const down: Connection[] = []
  const others = Object.values(features).filter((f) => f.id !== self.id).sort((a, b) => a.title.localeCompare(b.title))
  for (const other of others) {
    if (!other.tasks.some((t) => !finished(t) && t.dependsOn.some((ref) => own.has(ref)))) continue
    const name = otherName(self, other, projects)
    const tail = name === other.title ? name : `${name} · ${other.title}`
    down.push({ featureId: other.id, label: `→ ${tail} waits on this`, waiting: false })
  }
  return { up, down }
}

/** Who the feature's current task waits on: unmet other-feature tasks, then features it asked. */
export function waitingOn(self: FeatureView, features: Features, projects: ProjectInfo[]): string[] {
  const t = currentTask(self)
  if (!t || (t.status !== 'blocked' && !t.parked)) return []
  const names: string[] = []
  for (const ref of t.dependsOn) {
    if (!isExternalRef(ref)) continue
    const { feature, task } = refInfo(features, ref)
    if (task?.status === 'approved') continue
    names.push(feature ? otherName(self, feature, projects) : 'a deleted feature')
  }
  for (const r of t.requested ?? []) if (r.state === 'pending') names.push(requestTarget(r, self, features, projects))
  return [...new Set(names)]
}

/** The sidebar line: where the feature is, or who it is waiting on. */
export function featureLine(self: FeatureView, features: Features, projects: ProjectInfo[]): string {
  if (!self.blocked && !self.paused && self.phase === 'running') {
    const names = waitingOn(self, features, projects)
    const t = currentTask(self)
    if (t && names.length > 0) return `task ${taskNumber(self, t.id)}/${self.tasks.length} · waiting on ${names.join(', ')}`
  }
  return featureProgress(self)
}
