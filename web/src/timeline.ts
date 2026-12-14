import { actionSummary, SKILL_TEXT_PREFIX } from '../../shared/tools.ts'
import type { DecisionKind, DecisionOutcome, Draft, EventEnvelope } from '../../shared/types.ts'

/** A change to the session's model, effort or permission mode, made by you or reported by Claude. */
export type SettingsItem = {
  kind: 'settings'
  by: 'you' | 'claude'
  setting: 'model' | 'effort' | 'permissionMode'
  value: string | null
  effortReset?: true
}

export type QueueState = 'queued' | 'started' | 'done' | 'cancelled'

export type TimelineItem =
  | { kind: 'user'; id: string; text: string; queue: QueueState; started: boolean }
  /**
   * key: the row's key when it is not the id. A top-level text's is `msg:<messageId>:<n>`, n counting that message's
   * earlier texts, so the draft (draft: true) and the finished text that replaces it share a row.
   */
  | { kind: 'text'; id: string; text: string; key?: string; draft?: true }
  | { kind: 'thinking'; id: string; text: string }
  | {
      kind: 'action'
      id: string
      name: string
      input: unknown
      result?: { ok: boolean; content: string; truncated?: boolean }
      children: TimelineItem[]
      task?: { status: string; description?: string; summary?: string }
      /** Agents only: the turn or session ended while it had no final word. */
      stopped?: true
      /** For a Skill call: the text of the skill it loaded. */
      skillText?: string
      /** Your answer to the permission or gate card this call raised: the card folds into the call. */
      decision?: CallVerdict
    }
  | { kind: 'notice'; level: string; text: string }
  | SettingsItem
  /** A skill's text with no Skill call before it to go on. */
  | { kind: 'skill'; text: string }
  | {
      kind: 'decision'
      decisionId: string
      decisionKind: DecisionKind
      toolName: string
      input: Record<string, unknown>
      closed?: { how: 'answered' | 'withdrawn'; outcome?: DecisionOutcome }
      /** The agent whose tool call asked, when it sits under one. */
      agentLabel?: string
    }
  | { kind: 'turn'; ok: boolean; error?: string; durationMs?: number; stopped?: true }
  /** Two or more adjacent plain tool calls folded into one row. */
  | { kind: 'run'; id: string; actions: ActionItem[] }

/** `note` is the message you sent with a denial. */
export type CallVerdict = { outcome: 'allow' | 'deny'; note?: string }

export type UserItem = Extract<TimelineItem, { kind: 'user' }>
export type DecisionItem = Extract<TimelineItem, { kind: 'decision' }>
export type ActionItem = Extract<TimelineItem, { kind: 'action' }>
type KeyedItem = Extract<TimelineItem, { id: string }>

const ACTIVE_TASK = new Set(['started', 'progress', 'running', 'pending'])

export const isAgent = (item: TimelineItem): item is ActionItem => item.kind === 'action' && (item.name === 'Agent' || item.name === 'Task')

/**
 * Folds an event log into the conversation timeline. Frames arrive in whatever order Claude sent them, so a child,
 * result or task may precede its action: pass 1 creates every item (a repeated id replaces the earlier one in place),
 * pass 2 attaches queue states, results and tasks, then places each item under its parent in first-appearance order.
 * A parent that never appears, equals the item itself or would form a cycle leaves the item at top level.
 */
export function buildTimeline(events: EventEnvelope[]): TimelineItem[] {
  const byId = new Map<string, KeyedItem>()
  const actions = new Map<string, ActionItem>()
  const decisions = new Map<string, DecisionItem>()
  // Decision id -> the tool call that asked.
  const askedBy = new Map<string, string>()
  const entries: { item: TimelineItem; parentId?: string }[] = []

  const add = (item: TimelineItem, parentId?: string) => entries.push(parentId === undefined ? { item } : { item, parentId })
  // A skill's text arrives just after its Skill call's result and does not name the call: it goes on the latest one.
  let lastSkill: ActionItem | undefined
  const skillText = (text: string) => {
    if (lastSkill && lastSkill.skillText === undefined) lastSkill.skillText = text
    else add({ kind: 'skill', text })
  }

  // Message id -> top-level texts seen so far, for each text's key.
  const textsIn = new Map<string, number>()

  // Pass 1: create items.
  for (const { event: e } of events) {
    switch (e.type) {
      case 'user.message': {
        const old = byId.get(e.id)
        if (old?.kind === 'user') old.text = e.text
        else {
          const item: KeyedItem = { kind: 'user', id: e.id, text: e.text, queue: 'queued', started: false }
          byId.set(e.id, item)
          add(item)
        }
        break
      }
      case 'assistant.text':
      case 'assistant.thinking': {
        const kind = e.type === 'assistant.text' ? 'text' : 'thinking'
        // Claude Code sends most thinking with no visible text (FINDINGS #22): nothing to show, and no blank to keep.
        if (kind === 'thinking' && e.text.trim() === '') break
        const old = byId.get(e.id)
        if (old && old.kind === kind) (old as { text: string }).text = e.text
        else {
          let item: KeyedItem
          if (e.type === 'assistant.text' && e.messageId !== undefined && e.parentToolUseId === undefined) {
            const n = textsIn.get(e.messageId) ?? 0
            textsIn.set(e.messageId, n + 1)
            item = { kind: 'text', id: e.id, text: e.text, key: `msg:${e.messageId}:${n}` }
          } else item = { kind, id: e.id, text: e.text } as Extract<TimelineItem, { kind: 'text' | 'thinking' }>
          byId.set(e.id, item)
          add(item, e.parentToolUseId)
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
          add(item, e.parentToolUseId)
          if (e.name === 'Skill') lastSkill = item
        }
        break
      }
      case 'decision.open':
        if (!decisions.has(e.decision.id)) {
          const item: DecisionItem = {
            kind: 'decision',
            decisionId: e.decision.id,
            decisionKind: e.decision.kind,
            toolName: e.decision.toolName,
            input: e.decision.input,
          }
          decisions.set(e.decision.id, item)
          if (e.decision.toolUseId !== undefined) askedBy.set(e.decision.id, e.decision.toolUseId)
          add(item)
        }
        break
      case 'notice':
        // Older logs kept a loaded skill's text as an info notice.
        if (e.level === 'info' && e.text.startsWith(SKILL_TEXT_PREFIX)) skillText(e.text)
        else add({ kind: 'notice', level: e.level, text: e.text })
        break
      case 'settings.changed':
        add({
          kind: 'settings',
          by: e.by,
          setting: e.setting,
          value: e.value,
          ...(e.effortReset ? { effortReset: true as const } : {}),
        })
        break
      case 'skill.loaded':
        skillText(e.text)
        break
      case 'turn.done':
        add({ kind: 'turn', ok: e.ok, ...(e.error !== undefined ? { error: e.error } : {}), ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}), ...(e.stopped ? { stopped: true as const } : {}) })
        break
      default:
        break
    }
  }

  // Pass 2a: updates that refer to items by id, now that every item exists.
  for (const { event: e } of events) {
    switch (e.type) {
      case 'user.queue': {
        const item = byId.get(e.id)
        if (item?.kind === 'user') {
          item.queue = e.queue
          if (e.queue === 'started' || e.queue === 'done') item.started = true
        }
        break
      }
      case 'decision.closed': {
        const item = decisions.get(e.id)
        if (item) item.closed = { how: e.how, ...(e.outcome !== undefined ? { outcome: e.outcome } : {}) }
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
      default:
        break
    }
  }

  // Pass 2a-stopped: an agent still unfinished when its turn or the session ended was stopped. Every agent, foreground
  // or background, gets task frames (FINDINGS #2), so what counts is the state so far: an agent with no result at turn
  // end was cut off, unless an agent above it is a background one still working (it has its result, its task is live).
  const seenAgents: ActionItem[] = []
  const seenIds = new Set<string>()
  const parentOf = new Map<string, string>()
  const hasResult = new Set<string>()
  const taskNow = new Map<string, string>()
  // Agents whose result this turn was a rejection: a stop interrupts the running tool that way (FINDINGS #6).
  let rejectedThisTurn: ActionItem[] = []
  const underLiveBackground = (id: string): boolean => {
    const seen = new Set<string>([id])
    for (let p = parentOf.get(id); p !== undefined && !seen.has(p); p = parentOf.get(p)) {
      seen.add(p)
      const a = actions.get(p)
      const status = taskNow.get(p)
      if (a && isAgent(a) && hasResult.has(p) && status !== undefined && ACTIVE_TASK.has(status)) return true
    }
    return false
  }
  for (const { event: e } of events) {
    if (e.type === 'tool.call') {
      if (e.parentToolUseId !== undefined && !parentOf.has(e.id)) parentOf.set(e.id, e.parentToolUseId)
      const a = actions.get(e.id)
      if (a && isAgent(a) && !seenIds.has(a.id)) {
        seenIds.add(a.id)
        seenAgents.push(a)
      }
    } else if (e.type === 'tool.result') {
      hasResult.add(e.id)
      const a = actions.get(e.id)
      if (a && isAgent(a) && !e.ok) rejectedThisTurn.push(a)
    } else if (e.type === 'task') {
      if (e.toolUseId !== undefined) taskNow.set(e.toolUseId, e.status)
    } else if (e.type === 'turn.done') {
      for (const a of seenAgents) if (!hasResult.has(a.id) && !underLiveBackground(a.id)) a.stopped = true
      if (e.stopped) for (const a of rejectedThisTurn) a.stopped = true
      rejectedThisTurn = []
    } else if (e.type === 'session.exited') {
      for (const a of seenAgents) {
        const finished = a.task ? !ACTIVE_TASK.has(a.task.status) : a.result !== undefined
        if (!finished) a.stopped = true
      }
    }
  }

  // Decision labels: the nearest agent above the call that asked (an Agent call itself is asked for by its caller).
  for (const { event: e } of events) {
    const d = e.type === 'decision.open' ? decisions.get(e.decision.id) : undefined
    if (!d || e.type !== 'decision.open' || e.decision.toolUseId === undefined) continue
    const seen = new Set<string>([e.decision.toolUseId])
    for (let id = parentOf.get(e.decision.toolUseId); id !== undefined && !seen.has(id); id = parentOf.get(id)) {
      seen.add(id)
      const a = actions.get(id)
      if (a && isAgent(a)) {
        d.agentLabel = actionSummary(a.name, a.input)
        break
      }
    }
  }

  // An answered permission or gate card becomes part of the call that asked: the call carries the verdict and the card
  // leaves the timeline. Open, withdrawn, question and plan cards keep their rows, as do cards whose call isn't here
  // and cards on an Agent call (its row has nowhere to show a verdict). Of two cards on one call, a denial wins.
  const folded = new Set<DecisionItem>()
  for (const [id, d] of decisions) {
    const callId = askedBy.get(id)
    const call = callId === undefined ? undefined : actions.get(callId)
    const o = d.closed?.how === 'answered' ? d.closed.outcome : undefined
    if (!call || isAgent(call as TimelineItem) || (d.decisionKind !== 'permission' && d.decisionKind !== 'gate')) continue
    if (o?.kind !== 'allow' && o?.kind !== 'deny') continue
    if (call.decision?.outcome !== 'deny') call.decision = o.kind === 'allow' ? { outcome: 'allow' } : { outcome: 'deny', ...(o.message ? { note: o.message } : {}) }
    folded.add(d)
  }

  // Pass 2b: placement. `placedUnder` holds the parents actually used, so a cycle is cut where it closes.
  const top: TimelineItem[] = []
  const placedUnder = new Map<string, string>()
  const closesCycle = (id: string, parentId: string): boolean => {
    const seen = new Set<string>()
    for (let p: string | undefined = parentId; p !== undefined && !seen.has(p); p = placedUnder.get(p)) {
      if (p === id) return true
      seen.add(p)
    }
    return false
  }
  for (const { item, parentId } of entries) {
    if (item.kind === 'decision' && folded.has(item)) continue
    const parent = parentId === undefined ? undefined : actions.get(parentId)
    const id = 'id' in item ? item.id : undefined
    if (parent && parentId !== undefined && !(id !== undefined && closesCycle(id, parentId))) {
      if (id !== undefined) placedUnder.set(id, parentId)
      parent.children.push(item)
    } else top.push(item)
  }
  return foldThoughts(top)
}

/** Back-to-back thoughts read as one: each run of adjacent thinking items becomes the first, texts joined. */
function foldThoughts(items: TimelineItem[]): TimelineItem[] {
  const out: TimelineItem[] = []
  for (const item of items) {
    if (item.kind === 'action') item.children = foldThoughts(item.children)
    const prev = out[out.length - 1]
    if (item.kind === 'thinking' && prev?.kind === 'thinking') out[out.length - 1] = { ...prev, text: `${prev.text}\n\n${item.text}` }
    else out.push(item)
  }
  return out
}

/**
 * The row for the reply being written, to go after items (a built, top-level timeline). Its key is the one the finished
 * text will get, so that text takes the draft's place and measured height.
 */
export function draftItem(items: TimelineItem[], draft: Draft): TimelineItem {
  const prefix = `msg:${draft.messageId}:`
  const n = items.filter((it) => it.kind === 'text' && it.key?.startsWith(prefix)).length
  return { kind: 'text', id: 'draft', key: `${prefix}${n}`, text: draft.text, draft: true }
}

/** Queued messages wait below the conversation as "Up next"; everything else stays in the timeline. */
export function splitUpNext(items: TimelineItem[]): { timeline: TimelineItem[]; upNext: UserItem[] } {
  const timeline: TimelineItem[] = []
  const upNext: UserItem[] = []
  for (const item of items) {
    if (item.kind === 'user' && item.queue === 'queued') upNext.push(item)
    else timeline.push(item)
  }
  return { timeline, upNext }
}

export type AgentStatus = 'running' | 'done' | 'failed' | 'stopped'
export type AgentInfo = { status: AgentStatus; description: string; calls: number; now?: string }

export function agentInfo(item: ActionItem): AgentInfo {
  let calls = 0
  let last: ActionItem | undefined
  // The page passes folded items, so a run's calls count too.
  const walk = (items: TimelineItem[]) => {
    for (const c of items) {
      if (c.kind === 'run') walk(c.actions)
      if (c.kind !== 'action') continue
      calls++
      if (!c.result) last = c
      walk(c.children)
    }
  }
  walk(item.children)
  // A task's final word wins; then a stop; then an error result; then a live task; then any result.
  const taskStatus = item.task?.status
  const finalTask = taskStatus !== undefined && !ACTIVE_TASK.has(taskStatus) ? taskStatus : undefined
  let status: AgentStatus
  if (finalTask !== undefined) status = finalTask === 'completed' ? 'done' : finalTask === 'failed' ? 'failed' : 'stopped'
  else if (item.stopped) status = 'stopped'
  else if (item.result?.ok === false) status = 'failed'
  else if (taskStatus !== undefined) status = 'running'
  else status = item.result ? 'done' : 'running'
  return {
    status,
    description: actionSummary(item.name, item.input),
    calls,
    ...(status === 'running' && last ? { now: actionSummary(last.name, last.input) } : {}),
  }
}

export { actionSummary }

/** Not an agent, and didn't fail, unless the failure is your denial: real errors stay on their own row. */
const isPlainCall = (item: TimelineItem): item is ActionItem =>
  item.kind === 'action' && (item.result?.ok !== false || item.decision?.outcome === 'deny') && !isAgent(item)

/** Folds runs of 2+ adjacent plain tool calls into one 'run' item, at every depth. Pure: returns copies. */
export function foldRuns(items: TimelineItem[]): TimelineItem[] {
  const out: TimelineItem[] = []
  let run: ActionItem[] = []
  const flush = () => {
    if (run.length >= 2) out.push({ kind: 'run', id: run[0]!.id, actions: run })
    else out.push(...run)
    run = []
  }
  for (const item of items) {
    const next = item.kind === 'action' ? { ...item, children: foldRuns(item.children) } : item
    if (next.kind === 'action' && isPlainCall(next)) run.push(next)
    else {
      flush()
      out.push(next)
    }
  }
  flush()
  return out
}

const RUN_VERBS: Record<string, [verb: string, noun: string]> = {
  Read: ['read', 'file'],
  Grep: ['searched', 'time'],
  Glob: ['searched', 'time'],
  Bash: ['ran', 'command'],
  PowerShell: ['ran', 'command'],
  Edit: ['edited', 'file'],
  Write: ['edited', 'file'],
  NotebookEdit: ['edited', 'file'],
}

/** 'Read 2 files, searched 1 time': counts per verb, in order of first appearance, then any you denied: ' (1 denied)'. */
export function runSummary(actions: ActionItem[]): string {
  const groups = new Map<string, { verb: string; noun: string; n: number }>()
  let denied = 0
  for (const a of actions) {
    if (a.decision?.outcome === 'deny') denied++
    const [verb, noun] = RUN_VERBS[a.name] ?? [`used ${a.name}`, 'time']
    const g = groups.get(verb) ?? { verb, noun, n: 0 }
    g.n++
    groups.set(verb, g)
  }
  const text = [...groups.values()].map((g) => `${g.verb} ${g.n} ${g.noun}${g.n === 1 ? '' : 's'}`).join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1) + (denied > 0 ? ` (${denied} denied)` : '')
}
