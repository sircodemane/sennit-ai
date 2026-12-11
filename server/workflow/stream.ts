import type { MessageBody, StreamMessage, Task } from '../../shared/workflow.ts'
import { dependentsOf, type World, type WorldFeature } from './deps.ts'
import { sameText } from './tasks.ts'

type Assess = 'none' | 'pending'
const isOpen = (t: Task): boolean => t.status !== 'approved' && t.status !== 'skipped'

/** Whether a feature's lead should look at a message of this kind: never twice in one chain (the trail). */
export function assessFor(r: WorldFeature, kind: MessageBody['kind'], trail: string[]): Assess {
  if (trail.includes(r.feature.id)) return 'none'
  const phase = r.feature.phase
  if (kind === 'task_request') return ['plan_review', 'preparing', 'running', 'done'].includes(phase) ? 'pending' : 'none'
  if (kind === 'plan_changed' || kind === 'announce' || kind === 'overlap') return phase === 'running' && r.tasks.some(isOpen) ? 'pending' : 'none'
  return 'none'
}

export function recipientsOf(world: World, senderId: string, body: MessageBody, trail: string[]): { featureId: string; assess: Assess }[] {
  if (body.kind !== 'approved' && body.kind !== 'plan_changed' && body.kind !== 'announce') return []
  const ids = [...new Set(dependentsOf(world, senderId).map((d) => d.featureId))]
  return ids.map((featureId) => ({ featureId, assess: assessFor(world.get(featureId)!, body.kind, trail) }))
}

const norm = (s: string, platform: NodeJS.Platform): string => {
  const slashed = s.replace(/\\/g, '/')
  return platform === 'win32' ? slashed.toLowerCase() : slashed
}

/** The path-like words of a free-text area: those with a `/` or `.`, cleaned of backticks, quotes, `:<line>` and a trailing `/`. */
function areaTokens(area: string): string[] {
  return area.split(/[\s,]+/)
    .filter((w) => w.includes('/') || w.includes('.'))
    .map((w) => w.replace(/[`'"]/g, '').replace(/:\d+$/, '').replace(/\/+$/, ''))
    .filter(Boolean)
}

const globToRegex = (token: string): string => token.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')

export function areaMatches(area: string, file: string, platform: NodeJS.Platform = process.platform): boolean {
  const f = norm(file, platform)
  const base = f.slice(f.lastIndexOf('/') + 1)
  return areaTokens(norm(area, platform)).some((token) => {
    const re = new RegExp(`^${globToRegex(token)}$`)
    const prefix = new RegExp(`^${globToRegex(token)}/`)
    return re.test(f) || prefix.test(f) || (!token.includes('/') && re.test(base))
  })
}

export function overlapsFor(
  world: World, senderId: string, files: string[],
  o: { sameRepo(a: string, b: string): boolean; changed: Map<string, string[]>; skip: Set<string> },
): { featureId: string; files: string[]; matches: string[] }[] {
  const out: { featureId: string; files: string[]; matches: string[] }[] = []
  for (const [id, wf] of world) {
    if (id === senderId || wf.feature.phase === 'done' || o.skip.has(id) || !o.sameRepo(senderId, id)) continue
    const hit = new Set<string>()
    const matches: string[] = []
    const ordered = [...wf.tasks].sort((a, b) => a.order - b.order)
    ordered.forEach((t, i) => {
      if (!isOpen(t)) return
      for (const area of t.areas) {
        const matched = files.filter((f) => areaMatches(area, f))
        if (!matched.length) continue
        matched.forEach((f) => hit.add(f))
        matches.push(`task ${i + 1} "${t.title}" plans ${area}`)
      }
    })
    for (const f of o.changed.get(id) ?? []) {
      if (!files.includes(f)) continue
      hit.add(f)
      matches.push(`already changed ${f}`)
    }
    if (matches.length) out.push({ featureId: id, files: files.filter((f) => hit.has(f)), matches })
  }
  return out
}

export function planDiff(before: Task[], after: Task[]): { added: string[]; removed: string[]; edited: string[] } {
  const was = new Map(before.map((t) => [t.id, t]))
  const now = new Set(after.map((t) => t.id))
  return {
    added: after.filter((t) => !was.has(t.id)).map((t) => t.title),
    removed: before.filter((t) => !now.has(t.id)).map((t) => t.title),
    edited: after.filter((t) => was.has(t.id) && !sameText(was.get(t.id)!, t)).map((t) => t.title),
  }
}

export function trailOf(messages: StreamMessage[]): string[] {
  return [...new Set(messages.flatMap((m) => m.trail))]
}

export function messageLine(m: StreamMessage): string {
  const from = `${m.from.title} (feature ${m.from.featureId})`
  const b = m.body
  switch (b.kind) {
    case 'approved': return `${from} approved task "${b.taskTitle}": ${b.summary} (files: ${b.files.join(', ') || 'none'})`
    case 'plan_changed': {
      const parts = [...b.added.map((a) => `added "${a}"`), ...b.removed.map((r) => `removed "${r}"`), ...b.edited.map((e) => `edited "${e}"`)]
      if (!parts.length && b.specVersion !== undefined) return `${from} saved spec version ${b.specVersion}.`
      return `${from} changed its plan: ${parts.join('; ')}`
    }
    case 'announce': return `${from}: ${b.summary}`
    case 'task_request': return `${from} requests a task, "${b.task.title}": ${b.why}`
    case 'overlap': return `${from} approved "${b.taskTitle}", which changed files your work touches: ${b.files.join(', ')} (${b.matches.join('; ')})`
  }
}
