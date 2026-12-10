import type { EventEnvelope } from '../../shared/types'

export type TaskRow = {
  id: string
  description: string
  kind?: string
  startedAt?: string
  toolUseId?: string
  parentTaskId?: string
  subagentType?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  summary?: string
  ambient: boolean
  hasOutput: boolean
}
export type TaskList = { running: TaskRow[]; watching: TaskRow[]; finished: TaskRow[] }

type End = 'completed' | 'failed' | 'stopped'
const isEnd = (s: string): s is End => s === 'completed' || s === 'failed' || s === 'stopped'

type Acc = {
  order: number
  lastIndex: number
  endIndex?: number
  startedAt?: string
  description: string
  kind?: string
  toolUseId?: string
  parentTaskId?: string
  subagentType?: string
  summary?: string
  end?: End
}

/** Builds the tray's rows from the session log; `live` is the server's current task set. */
export function listBackgroundTasks(events: EventEnvelope[], live: { id: string; ambient: boolean }[]): TaskList {
  const accs = new Map<string, Acc>()
  const listed = new Set<string>()
  const firstSeen = new Map<string, string>()
  const touch = (id: string, i: number, at: string): Acc => {
    let a = accs.get(id)
    if (!a) accs.set(id, (a = { order: i, lastIndex: i, description: id }))
    a.lastIndex = i
    if (!firstSeen.has(id)) firstSeen.set(id, at)
    return a
  }
  events.forEach((env, i) => {
    const e = env.event
    if (e.type === 'background') {
      for (const t of e.tasks) {
        listed.add(t.id)
        const a = touch(t.id, i, env.at)
        a.description = t.description
        a.kind ??= t.kind
        a.parentTaskId ??= t.parentTaskId
        a.subagentType ??= t.subagentType
      }
    } else if (e.type === 'task') {
      const a = touch(e.taskId, i, env.at)
      a.kind ??= e.kind
      a.toolUseId ??= e.toolUseId
      if (e.description) a.description = e.description
      if (e.summary !== undefined) a.summary = e.summary
      if (isEnd(e.status)) {
        a.end = e.status
        a.endIndex = i
      } else {
        // A non-end status after an end means the task was restarted, so it is no longer ended.
        a.end = undefined
        a.endIndex = undefined
      }
    }
  })

  const liveById = new Map(live.map((l) => [l.id, l.ambient]))
  const cleared = clearedIds(events)
  const rows: { row: TaskRow; order: number; endAt: number }[] = []
  for (const id of listed) {
    const a = accs.get(id)!
    const running = liveById.has(id)
    const row: TaskRow = {
      id,
      description: a.description,
      kind: a.kind,
      startedAt: firstSeen.get(id),
      toolUseId: a.toolUseId,
      parentTaskId: a.parentTaskId,
      subagentType: a.subagentType,
      status: running ? 'running' : (a.end ?? 'stopped'),
      summary: a.summary,
      ambient: running ? liveById.get(id)! : false,
      hasOutput: a.kind !== 'local_agent' && a.kind !== 'local_workflow' && !(a.kind === undefined && a.toolUseId !== undefined),
    }
    rows.push({ row, order: a.order, endAt: a.endIndex ?? a.lastIndex })
  }
  const byStart = (x: { order: number }, y: { order: number }) => x.order - y.order
  const list: TaskList = { running: [], watching: [], finished: [] }
  list.running = rows.filter((r) => r.row.status === 'running' && !r.row.ambient).sort(byStart).map((r) => r.row)
  list.watching = rows.filter((r) => r.row.status === 'running' && r.row.ambient).sort(byStart).map((r) => r.row)
  list.finished = rows
    .filter((r) => r.row.status !== 'running' && !cleared.has(r.row.id))
    .sort((x, y) => y.endAt - x.endAt)
    .map((r) => r.row)
  return list
}

/**
 * Ids (task ids and Agent tool-use ids) that had finished when the last tasks.cleared was logged.
 * When that marker records the live set (`live`, even []), every task id listed in a background
 * event before it and not in `live` also counts as finished: this clears tasks orphaned by a hard
 * crash, which never get a session.exited. That rule adds task ids only, never tool-use ids.
 */
export function clearedIds(events: EventEnvelope[]): Set<string> {
  let marker = -1
  events.forEach((env, i) => {
    if (env.event.type === 'tasks.cleared') marker = i
  })
  const out = new Set<string>()
  if (marker < 0) return out

  const markerEvent = events[marker].event
  const live = markerEvent.type === 'tasks.cleared' && markerEvent.live ? new Set(markerEvent.live) : undefined
  const listedBefore = new Set<string>()
  let prev = new Set<string>()
  const agentIds = new Set<string>()
  const resultBefore = new Set<string>()
  const framed = new Set<string>()
  const toolOf = new Map<string, string>() // task id -> tool-use id, from whichever frame carried it
  const open = new Set<string>() // tasks seen and not yet ended
  const endTask = (id: string) => {
    out.add(id)
    const tu = toolOf.get(id)
    if (tu !== undefined) out.add(tu)
    open.delete(id)
  }
  for (let i = 0; i < events.length; i++) {
    const e = events[i].event
    if (e.type === 'task' && e.toolUseId !== undefined) {
      framed.add(e.toolUseId)
      toolOf.set(e.taskId, e.toolUseId)
    }
    if (i >= marker) continue
    if (e.type === 'background') {
      const now = new Set(e.tasks.map((t) => t.id))
      for (const id of now) listedBefore.add(id)
      for (const id of prev) if (!now.has(id)) endTask(id)
      for (const id of now) open.add(id)
      prev = now
    } else if (e.type === 'task') {
      if (isEnd(e.status)) endTask(e.taskId)
      else open.add(e.taskId)
    } else if (e.type === 'tool.call') {
      if (e.name === 'Agent' || e.name === 'Task') agentIds.add(e.id)
    } else if (e.type === 'tool.result') {
      if (agentIds.has(e.id)) {
        resultBefore.add(e.id)
        agentIds.delete(e.id)
      }
    } else if (e.type === 'session.exited') {
      // The process is gone: whatever was still open can never finish.
      for (const id of [...open]) endTask(id)
      for (const id of agentIds) out.add(id)
      agentIds.clear()
      prev = new Set()
    }
  }
  for (const id of resultBefore) if (!framed.has(id)) out.add(id)
  if (live) for (const id of listedBefore) if (!live.has(id)) out.add(id)
  return out
}
