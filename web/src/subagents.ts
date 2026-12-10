import { agentInfo, isAgent } from './timeline.ts'
import type { ActionItem, TimelineItem } from './timeline.ts'

/** The session's own subagents, in timeline order. Agents nested inside another agent are not listed. */
export function listSubagents(items: TimelineItem[]): ActionItem[] {
  return items.filter(isAgent)
}

/** The agent the panel shows: the one picked while it is listed, else the newest running one, else the newest. */
export function pickAgent(agents: ActionItem[], picked: string | undefined): string | undefined {
  if (picked !== undefined && agents.some((a) => a.id === picked)) return picked
  const running = agents.findLast((a) => agentInfo(a).status === 'running')
  return (running ?? agents[agents.length - 1])?.id
}
