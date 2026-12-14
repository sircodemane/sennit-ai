import { actionSummary } from '../../shared/tools.ts'
import type { EventEnvelope } from '../../shared/types.ts'

export type TurnActivity = { kind: 'thinking' } | { kind: 'tool'; tool: string; summary: string } | { kind: 'waiting' } | { kind: 'writing' }

/**
 * What the current turn is doing, for the activity line; null when no turn is running. The turn began at the first
 * `state: running` after the last `turn.done` or `session.exited` (Claude exiting mid-turn ends the turn without a
 * `turn.done`). Claude may run several top-level tools at once, so every call without a result counts as open and the
 * most recent open one is shown.
 */
export function turnActivity(events: EventEnvelope[], openDecisions: number, writing = false): { activity: TurnActivity; startedAt: string } | null {
  let lastDone = -1
  for (let i = events.length - 1; i >= 0; i--) {
    const type = events[i]?.event.type
    if (type === 'turn.done' || type === 'session.exited') {
      lastDone = i
      break
    }
  }
  const turn = events.slice(lastDone + 1)
  const start = turn.find((e) => e.event.type === 'state' && e.event.state === 'running')
  if (!start) return null

  const open = new Map<string, { tool: string; summary: string }>()
  for (const { event: e } of turn) {
    if (e.type === 'tool.call' && e.parentToolUseId === undefined) open.set(e.id, { tool: e.name, summary: actionSummary(e.name, e.input) })
    else if (e.type === 'tool.result') open.delete(e.id)
  }
  const latest = [...open.values()].pop()
  const activity: TurnActivity = openDecisions > 0 ? { kind: 'waiting' } : latest ? { kind: 'tool', ...latest } : writing ? { kind: 'writing' } : { kind: 'thinking' }
  return { activity, startedAt: start.at }
}
