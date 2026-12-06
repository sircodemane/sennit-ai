import type { EventEnvelope } from '../../shared/types.ts'

export type QueueState = 'queued' | 'started' | 'done' | 'cancelled'

export type TimelineItem =
  | { kind: 'user'; id: string; text: string; queue: QueueState }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'thinking'; id: string; text: string }
  | {
      kind: 'action'
      id: string
      name: string
      input: unknown
      result?: { ok: boolean; content: string; truncated?: boolean }
      children: TimelineItem[]
      task?: { status: string; description?: string; summary?: string }
    }
  | { kind: 'notice'; level: string; text: string }
  | { kind: 'decision'; decisionId: string }
  | { kind: 'turn'; ok: boolean; error?: string }

type ActionItem = Extract<TimelineItem, { kind: 'action' }>
type KeyedItem = Extract<TimelineItem, { id: string }>

/**
 * Folds an event log into the conversation timeline in one pass. Items with a repeated id are replaced in place;
 * items whose parent action is unknown stay at top level. Linear in the number of events.
 */
export function buildTimeline(events: EventEnvelope[]): TimelineItem[] {
  const top: TimelineItem[] = []
  const byId = new Map<string, KeyedItem>()
  const actions = new Map<string, ActionItem>()

  const place = (item: TimelineItem, parentId?: string) => {
    const parent = parentId === undefined ? undefined : actions.get(parentId)
    ;(parent ? parent.children : top).push(item)
  }

  for (const { event: e } of events) {
    switch (e.type) {
      case 'user.message': {
        const old = byId.get(e.id)
        if (old?.kind === 'user') old.text = e.text
        else {
          const item: KeyedItem = { kind: 'user', id: e.id, text: e.text, queue: 'queued' }
          byId.set(e.id, item)
          top.push(item)
        }
        break
      }
      case 'user.queue': {
        const item = byId.get(e.id)
        if (item?.kind === 'user') item.queue = e.queue
        break
      }
      case 'assistant.text':
      case 'assistant.thinking': {
        const kind = e.type === 'assistant.text' ? 'text' : 'thinking'
        const old = byId.get(e.id)
        if (old && old.kind === kind) (old as { text: string }).text = e.text
        else {
          const item: KeyedItem = { kind, id: e.id, text: e.text } as Extract<TimelineItem, { kind: 'text' | 'thinking' }>
          byId.set(e.id, item)
          place(item, e.parentToolUseId)
        }
        break
      }
      case 'tool.call': {
        const old = actions.get(e.id)
        if (old) {
          old.name = e.name
          old.input = e.input
        } else {
          const item: ActionItem = { kind: 'action', id: e.id, name: e.name, input: e.input, children: [] }
          actions.set(e.id, item)
          byId.set(e.id, item)
          place(item, e.parentToolUseId)
        }
        break
      }
      case 'tool.result': {
        const action = actions.get(e.id)
        if (action) action.result = { ok: e.ok, content: e.content, ...(e.truncated ? { truncated: true } : {}) }
        break
      }
      case 'task': {
        const action = e.toolUseId === undefined ? undefined : actions.get(e.toolUseId)
        if (action) {
          const description = e.description ?? action.task?.description
          const summary = e.summary ?? action.task?.summary
          action.task = {
            status: e.status,
            ...(description !== undefined ? { description } : {}),
            ...(summary !== undefined ? { summary } : {}),
          }
        }
        break
      }
      case 'decision.open':
        top.push({ kind: 'decision', decisionId: e.decision.id })
        break
      case 'notice':
        top.push({ kind: 'notice', level: e.level, text: e.text })
        break
      case 'turn.done':
        top.push({ kind: 'turn', ok: e.ok, ...(e.error !== undefined ? { error: e.error } : {}) })
        break
      default:
        break
    }
  }
  return top
}

/** Shell tools show their command; the server keeps the authoritative list in server/gates/shell-tools.ts. */
const SHELL_TOOLS = ['Bash', 'PowerShell', 'Monitor']
const PATH_TOOLS = ['Read', 'Edit', 'Write']

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The one-line argument shown in `Name(summary)`. Untruncated; the view truncates. */
export function actionSummary(name: string, input: unknown): string {
  const o = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  let s: string | undefined
  if (SHELL_TOOLS.includes(name)) s = str(o.command)
  else if (PATH_TOOLS.includes(name)) s = str(o.file_path) ?? str(o.path)
  else if (name === 'Agent') s = str(o.description)
  s ??= Object.values(o).find((v): v is string => typeof v === 'string')
  return (s ?? '').replace(/\s+/g, ' ').trim()
}
