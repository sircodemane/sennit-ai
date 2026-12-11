import { isExternalRef, parseRef, type Feature, type Task } from '../../shared/workflow.ts'
import { samePath } from '../paths.ts'
import { LOCKED } from './tasks.ts'

export type WorldFeature = { feature: Feature; tasks: Task[]; projectTitle: string }
/** Every live feature by id; deleted features are absent. */
export type World = Map<string, WorldFeature>
export type DepState = { state: 'met' } | { state: 'waiting' } | { state: 'lost'; detail: string }

const byOrder = (tasks: Task[]): Task[] => [...tasks].sort((a, b) => a.order - b.order)
/** The task's 1-based position in its feature's run order: the number the UI shows. */
const numberOf = (tasks: Task[], taskId: string): number => byOrder(tasks).findIndex((t) => t.id === taskId) + 1

/** Deleted features' titles by id, so a lost dependency names the feature rather than its id. */
export type RemovedTitles = ReadonlyMap<string, string>
const DELETED_UNNAMED = 'A feature this task depended on was deleted.'

/** `linkedTitle`: the upstream's title a link of the dependent task recorded, used when `removed` has none. */
export function depState(world: World, ref: string, removed?: RemovedTitles, linkedTitle?: string): DepState {
  const parsed = parseRef(ref)
  const up = parsed && world.get(parsed.featureId)
  if (!parsed) return { state: 'lost', detail: `${ref} is not a task reference` }
  if (!up) {
    const name = removed?.get(parsed.featureId) ?? linkedTitle
    return { state: 'lost', detail: name !== undefined ? `${name} was deleted` : DELETED_UNNAMED }
  }
  const title = up.feature.title
  const task = up.tasks.find((t) => t.id === parsed.taskId)
  if (!task) return { state: 'lost', detail: `${title} no longer has that task` }
  if (task.status === 'approved') return { state: 'met' }
  if (task.status === 'skipped') return { state: 'lost', detail: `${title} · task ${numberOf(up.tasks, task.id)} was skipped` }
  return { state: 'waiting' }
}

export function depStatesFor(world: World, featureId: string, removed?: RemovedTitles): Record<string, DepState> {
  const out: Record<string, DepState> = {}
  for (const t of world.get(featureId)?.tasks ?? []) {
    for (const ref of t.dependsOn) {
      if (isExternalRef(ref)) out[ref] = depState(world, ref, removed, t.links?.find((l) => l.ref === ref)?.upstreamTitle)
    }
  }
  return out
}

/** `open`: only dependent tasks not yet approved or skipped, the ones a change can still affect. */
export function dependentsOf(
  world: World, featureId: string, taskIds?: string[], o: { open?: boolean } = {},
): { featureId: string; taskId: string; line: string }[] {
  const out: { featureId: string; taskId: string; line: string }[] = []
  const up = world.get(featureId)
  for (const [id, wf] of world) {
    if (id === featureId) continue
    for (const t of byOrder(wf.tasks)) {
      if (o.open && (t.status === 'approved' || t.status === 'skipped')) continue
      for (const ref of t.dependsOn) {
        const p = isExternalRef(ref) ? parseRef(ref) : undefined
        if (!p || p.featureId !== featureId || (taskIds && !taskIds.includes(p.taskId))) continue
        const upTitle = up?.tasks.find((u) => u.id === p.taskId)?.title ?? p.taskId
        out.push({ featureId: id, taskId: t.id, line: `${wf.feature.title} · task ${numberOf(wf.tasks, t.id)} depends on "${upTitle}"` })
      }
    }
  }
  return out
}

/**
 * What is wrong with the tasks' dependencies on other features, plus any deadlock. Refs of approved or skipped tasks
 * are history and never checked; given the `stored` tasks (an edit), only refs a task did not already have are.
 */
export function checkExternal(world: World, featureId: string, tasks: Task[], stored?: Task[]): string[] {
  const errors: string[] = []
  const noPlan = new Set<string>()
  for (const t of byOrder(tasks)) {
    if (t.status === 'approved' || t.status === 'skipped') continue
    const n = numberOf(tasks, t.id)
    const had = stored?.find((s) => s.id === t.id)?.dependsOn ?? []
    for (const ref of t.dependsOn.filter((r) => isExternalRef(r) && !had.includes(r))) {
      const p = parseRef(ref)
      if (!p) { errors.push(`Task ${n} depends on "${ref}", which is not a task reference.`); continue }
      if (p.featureId === featureId) { errors.push(`Task ${n} depends on "${ref}": use the task's own key.`); continue }
      const up = world.get(p.featureId)
      if (!up) { errors.push(`Task ${n} depends on a feature Sennit doesn't have ("${ref}").`); continue }
      if (up.feature.phase === 'requirements' || up.feature.phase === 'planning') {
        if (!noPlan.has(p.featureId)) {
          noPlan.add(p.featureId)
          errors.push(`${up.feature.title} has no saved plan yet; request a task from it later, or add the dependency once it has one.`)
        }
        continue
      }
      if (!up.tasks.some((u) => u.id === p.taskId)) errors.push(`Task ${n} depends on "${ref}", but ${up.feature.title} has no such task.`)
    }
  }
  const cycle = findCycle(world, featureId, tasks)
  if (cycle) errors.push(`These tasks would wait on each other forever: ${cycle.join(' → ')}.`)
  return errors
}

/** The first dependency cycle among unfinished tasks, as `<feature title> · task <n>` labels closing back on the first. */
function findCycle(world: World, featureId: string, tasks: Task[]): string[] | undefined {
  const features = new Map<string, { title: string; tasks: Task[] }>()
  for (const [id, wf] of world) features.set(id, { title: wf.feature.title, tasks: wf.tasks })
  features.set(featureId, { title: world.get(featureId)?.feature.title ?? featureId, tasks })

  const open = (t: Task) => t.status !== 'approved' && t.status !== 'skipped'
  const key = (f: string, t: string) => `${f}/${t}`
  const label = new Map<string, string>()
  const edges = new Map<string, string[]>()
  for (const [fid, f] of features) {
    const ordered = byOrder(f.tasks)
    ordered.forEach((t, i) => {
      if (!open(t)) return
      const k = key(fid, t.id)
      label.set(k, `${f.title} · task ${i + 1}`)
      const out: string[] = []
      for (const ref of t.dependsOn) {
        const p = isExternalRef(ref) ? parseRef(ref) : { featureId: fid, taskId: ref }
        if (!p) continue
        const target = features.get(p.featureId)?.tasks.find((u) => u.id === p.taskId)
        if (target && open(target)) out.push(key(p.featureId, p.taskId))
      }
      const prev = ordered.slice(0, i).reverse().find(open)
      if (prev) out.push(key(fid, prev.id))
      edges.set(k, out)
    })
  }

  const done = new Set<string>()
  const stack: string[] = []
  const visit = (k: string): string[] | undefined => {
    const at = stack.indexOf(k)
    if (at >= 0) return [...stack.slice(at), k]
    if (done.has(k)) return undefined
    stack.push(k)
    for (const next of edges.get(k) ?? []) {
      const c = visit(next)
      if (c) return c
    }
    stack.pop()
    done.add(k)
    return undefined
  }
  for (const k of edges.keys()) {
    const c = visit(k)
    if (c) return c.map((x) => label.get(x) ?? x)
  }
  return undefined
}

/**
 * Where a task another feature asked for goes in this feature's list: last if that deadlocks nothing, else the latest
 * earlier spot that doesn't, never before the tasks that have started or need you (the rule editTasks enforces).
 */
export function placeRequested(
  world: World, featureId: string, current: Task[], fresh: Task, requesterTitle: string,
): { tasks: Task[]; position: number; reason?: string } | { error: string } {
  const ordered = byOrder(current)
  const lead = ordered.filter((t) => LOCKED.includes(t.status) || t.status === 'needs_you').length
  for (let position = ordered.length + 1; position > lead; position--) {
    const candidate = [...ordered.slice(0, position - 1), fresh, ...ordered.slice(position - 1)].map((t, i) => ({ ...t, order: i + 1 }))
    if (checkExternal(world, featureId, candidate, current).length) continue
    if (position === ordered.length + 1) return { tasks: candidate, position }
    const before = ordered[position - 1]
    return { tasks: candidate, position, reason: `Goes before task ${position} "${before.title}": at the end it would wait on ${requesterTitle} while ${requesterTitle} waits on it.` }
  }
  return { error: "Sennit can't place this task anywhere without a deadlock." }
}

/** A git remote as `host/path`: no scheme, user or `.git`, host lower-cased; `git@host:a/b` equals `https://host/a/b`. */
export function normalizeRemote(url: string): string {
  let rest = url.trim()
  if (/^[a-z]:[\\/]/i.test(rest)) {
    // A Windows drive path, not scp-like `host:path`: one case, forward slashes.
    return rest.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  }
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest)
  if (scheme) rest = rest.slice(scheme[0].length).replace(/^([^@/]*@)?([^:/]*):\d+(?=\/|$)/, '$1$2') // drop a `:port`
  else rest = rest.replace(/^([^@/]*@)?([^:/]+):(?!\/\/)/, '$1$2/') // scp-like `user@host:path`
  rest = rest.replace(/^[^@/]*@/, '').replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  const slash = rest.indexOf('/')
  return slash < 0 ? rest.toLowerCase() : rest.slice(0, slash).toLowerCase() + rest.slice(slash)
}

/** Two checkouts are one repo when they are the same folder, or have the same origin. */
export function sameRepo(
  a: { gitRoot: string; url?: string },
  b: { gitRoot: string; url?: string },
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (samePath(a.gitRoot, b.gitRoot, platform)) return true
  return a.url !== undefined && b.url !== undefined && normalizeRemote(a.url) === normalizeRemote(b.url)
}
