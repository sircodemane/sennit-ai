import { isExternalRef, type Task, type TaskEdit, type TaskPatch, type TaskStatus } from '../../shared/workflow.ts'

export const MAX_TASKS = 50
export const MAX_FIELD_CHARS = 4000 // now/want/doneWhen/testFirst; title <= MAX_TITLE_CHARS
const MAX_TITLE_CHARS = 200

/** The planner's input: tasks in run order; `key` is the planner's own label, used in dependsOn. */
export type PlannedTask = { key: string; title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas?: string[]; dependsOn?: string[] }
type Result = { ok: true; tasks: Task[]; seq: number } | { ok: false; errors: string[] }

export const LOCKED: TaskStatus[] = ['approved', 'skipped', 'implementing', 'agent_review', 'fixing', 'your_review']
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const highestId = (tasks: Task[]): number => tasks.reduce((m, t) => Math.max(m, Number(/^t(\d+)$/.exec(t.id)?.[1] ?? 0)), 0)
/** The last task number the feature has used: its saved `taskSeq`, or the highest `t<n>` among its tasks. */
export const seqOf = (feature: { taskSeq?: number }, tasks: Task[]): number => feature.taskSeq ?? highestId(tasks)
const label = (i: number, title: string): string => `Task ${i + 1} "${title}"`

function fresh(id: string, order: number, f: { title: string; now: string; want: string; doneWhen: string; testFirst?: string; areas: string[]; dependsOn: string[] }): Task {
  const t: Task = { id, order, title: f.title, now: f.now, want: f.want, doneWhen: f.doneWhen, areas: f.areas, dependsOn: f.dependsOn, status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [] }
  if (f.testFirst !== undefined) t.testFirst = f.testFirst
  return t
}

/** Field, dependency and order checks shared by validatePlan and editTasks. `dependsOn` holds ids. */
function checkList(tasks: Task[], name: (i: number) => string): string[] {
  const errors: string[] = []
  const index = new Map(tasks.map((t, i) => [t.id, i]))
  tasks.forEach((t, i) => {
    const n = name(i)
    if (!t.title.trim()) errors.push(`${n} needs a title.`)
    else if (t.title.length > MAX_TITLE_CHARS) errors.push(`${n} has a title over ${MAX_TITLE_CHARS} characters.`)
    if (!t.want.trim()) errors.push(`${n} needs a want.`)
    if (!t.doneWhen.trim()) errors.push(`${n} needs a doneWhen.`)
    for (const f of ['now', 'want', 'doneWhen', 'testFirst'] as const) {
      if ((t[f] ?? '').length > MAX_FIELD_CHARS) errors.push(`${n} has ${f} over ${MAX_FIELD_CHARS} characters.`)
    }
    for (const d of t.dependsOn) {
      if (isExternalRef(d)) continue // another feature's task: the runner checks it
      const at = index.get(d)
      if (at === undefined) errors.push(`${n} depends on "${d}", which is not in the list.`)
      else if (at >= i) errors.push(`${n} depends on "${tasks[at].title}", which does not come before it. Put dependencies first.`)
    }
  })
  return errors
}

export function validatePlan(input: unknown, o: { seq?: number } = {}): Result {
  const base = o.seq ?? 0
  if (!Array.isArray(input) || input.length === 0) return { ok: false, errors: ['Give at least one task.'] }
  const errors: string[] = []
  if (input.length > MAX_TASKS) errors.push(`Give at most ${MAX_TASKS} tasks (got ${input.length}).`)
  const items = input.map((x) => (isObj(x) ? x : {}))
  const idOfKey = new Map<string, string>()
  const titleOf = (i: number) => str(items[i].title)
  items.forEach((it, i) => {
    const key = str(it.key).trim()
    if (!key) errors.push(`${label(i, titleOf(i))} needs a key.`)
    else if (idOfKey.has(key)) errors.push(`${label(i, titleOf(i))} has a duplicate key "${key}".`)
    else idOfKey.set(key, `t${base + i + 1}`)
  })
  const tasks = items.map((it, i) => {
    const dependsOn: string[] = []
    for (const k of strList(it.dependsOn)) {
      const id = idOfKey.get(k)
      if (id === undefined && isExternalRef(k)) dependsOn.push(k)
      else if (id === undefined) errors.push(`${label(i, titleOf(i))} depends on "${k}", which no task has.`)
      else dependsOn.push(id)
    }
    return fresh(`t${base + i + 1}`, i + 1, {
      title: titleOf(i), now: str(it.now), want: str(it.want), doneWhen: str(it.doneWhen),
      testFirst: typeof it.testFirst === 'string' ? it.testFirst : undefined, areas: strList(it.areas), dependsOn,
    })
  })
  errors.push(...checkList(tasks, (i) => label(i, tasks[i].title)))
  return errors.length ? { ok: false, errors } : { ok: true, tasks, seq: base + tasks.length }
}

const TEXT_FIELDS = ['title', 'now', 'want', 'doneWhen', 'testFirst'] as const
export function sameText(t: Task, e: Task): boolean {
  return TEXT_FIELDS.every((f) => (t[f] ?? undefined) === (e[f] ?? undefined))
    && JSON.stringify(t.areas) === JSON.stringify(e.areas) && JSON.stringify(t.dependsOn) === JSON.stringify(e.dependsOn)
}

export function editTasks(current: Task[], edits: unknown, o: { seq?: number } = {}): Result {
  if (!Array.isArray(edits)) return { ok: false, errors: ['Give the task list as an array.'] }
  if (edits.length > MAX_TASKS) return { ok: false, errors: [`Give at most ${MAX_TASKS} tasks (got ${edits.length}).`] }
  const errors: string[] = []
  const byId = new Map(current.map((t) => [t.id, t]))
  let next = Math.max(o.seq ?? 0, highestId(current)) + 1
  const seen = new Set<string>()
  const built: Task[] = edits.map((raw, i) => {
    const e: Partial<TaskEdit> = isObj(raw) ? raw : {}
    const fields = {
      title: str(e.title), now: str(e.now), want: str(e.want), doneWhen: str(e.doneWhen),
      testFirst: typeof e.testFirst === 'string' ? e.testFirst : undefined, areas: strList(e.areas), dependsOn: strList(e.dependsOn),
    }
    if (e.id === undefined) return fresh(`t${next++}`, i + 1, fields)
    const old = byId.get(e.id)
    if (!old) {
      errors.push(`${label(i, fields.title)} has an unknown id "${e.id}".`)
      return fresh(e.id, i + 1, fields)
    }
    if (seen.has(e.id)) errors.push(`${label(i, fields.title)} repeats id "${e.id}".`)
    seen.add(e.id)
    const t: Task = { ...old, ...fields, order: i + 1 }
    if (fields.testFirst === undefined) delete t.testFirst
    return t
  })

  const locked = current.filter((t) => LOCKED.includes(t.status))
  const needsYou = current.filter((t) => t.status === 'needs_you')
  const mustLead = [...locked, ...needsYou]
  mustLead.forEach((old, i) => {
    if (built[i]?.id !== old.id) {
      errors.push(`Task "${old.title}" must stay at position ${i + 1}: ${LOCKED.includes(old.status) ? 'tasks that have started come first, in their current order' : 'the task that needs you comes right after them'}.`)
    }
  })
  locked.forEach((old) => {
    const b = built.find((t) => t.id === old.id)
    if (b && !sameText(old, b)) errors.push(`Task "${old.title}" is locked: it has started.`)
  })

  errors.push(...checkList(built, (i) => label(i, built[i].title)))
  return errors.length ? { ok: false, errors } : { ok: true, tasks: built, seq: next - 1 }
}

/** Suggested changes to waiting tasks, as the whole list of edits (ids kept) for editTasks to validate and apply. */
export function patchTasks(current: Task[], patches: TaskPatch[]): { ok: true; edits: TaskEdit[] } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const byId = new Map(current.map((t) => [t.id, t]))
  for (const p of patches) {
    const t = byId.get(p.id)
    if (!t) errors.push(`There is no task ${p.id}.`)
    else if (t.status !== 'waiting' && t.status !== 'blocked') errors.push(`Task "${t.title}" has started; this suggestion is out of date.`)
  }
  if (errors.length) return { ok: false, errors }
  const edits = current.map((t): TaskEdit => {
    const patch = patches.filter((p) => p.id === t.id).reduce<Partial<TaskEdit>>((all, p) => ({ ...all, ...p }), {})
    return { title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, ...(t.testFirst !== undefined ? { testFirst: t.testFirst } : {}), areas: t.areas, dependsOn: t.dependsOn, ...patch, id: t.id }
  })
  return { ok: true, edits }
}
