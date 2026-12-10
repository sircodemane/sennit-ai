import { agentInfo, isAgent } from './timeline.ts'
import type { ActionItem, TimelineItem } from './timeline.ts'

/** The session's own subagents, in timeline order. Agents nested inside another agent are not listed. */
export function listSubagents(items: TimelineItem[]): ActionItem[] {
  return items.filter(isAgent)
}

/** The agents the panel lists: those cleared while finished are left out, unless they run again. */
export function shownAgents(agents: ActionItem[], cleared: Set<string>): ActionItem[] {
  return agents.filter((a) => !cleared.has(a.id) || agentInfo(a).status === 'running')
}

/** The agent the panel shows: the one picked while it is listed, else the newest running one, else the newest. */
export function pickAgent(agents: ActionItem[], picked: string | undefined): string | undefined {
  if (picked !== undefined && agents.some((a) => a.id === picked)) return picked
  const running = agents.findLast((a) => agentInfo(a).status === 'running')
  return (running ?? agents[agents.length - 1])?.id
}

/** The top-level agent whose subtree holds the tool call `toolUseId` (or is that call itself), if any. */
export function topAgentFor(agents: ActionItem[], toolUseId: string): string | undefined {
  const holds = (items: TimelineItem[]): boolean =>
    items.some((it) => (it.kind === 'run' ? holds(it.actions) : it.kind === 'action' && (it.id === toolUseId || holds(it.children))))
  return agents.find((a) => a.id === toolUseId || holds(a.children))?.id
}
