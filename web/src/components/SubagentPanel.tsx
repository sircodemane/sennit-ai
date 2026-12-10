import { useLayoutEffect, useMemo, useRef } from 'react'
import { agentInfo, foldRuns } from '../timeline.ts'
import type { ActionItem } from '../timeline.ts'
import actionStyles from './ActionRow.module.css'
import agentStyles from './AgentRow.module.css'
import { AgentViewContext } from './agentView.ts'
import { STICK_PX } from './Conversation.tsx'
import { Item } from './Item.tsx'
import styles from './SubagentPanel.module.css'

function Entry({ agent, selected, onSelect }: { agent: ActionItem; selected: boolean; onSelect(id: string): void }) {
  const { status, description, calls } = agentInfo(agent)
  const className = [
    actionStyles.head,
    agentStyles.head,
    styles.entry,
    status === 'running' ? agentStyles.running : agentStyles.dim,
    status === 'failed' && agentStyles.failed,
    selected && agentStyles.selected,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <button type="button" className={className} title={description} aria-pressed={selected} onClick={() => onSelect(agent.id)}>
      <span className={agentStyles.dot} aria-hidden="true">
        ●
      </span>
      <span className={`${actionStyles.name} ${agentStyles.part} ${agentStyles.desc}`}>{description}</span>
      <span className={agentStyles.calls} title="tool calls">
        {calls}
      </span>
    </button>
  )
}

/** The selected agent's own items, in a scroll area that follows the latest while it is at the bottom. */
function Detail({ agent }: { agent: ActionItem }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const items = useMemo(() => foldRuns(agent.children), [agent.children])

  // Mounted per agent (keyed by id), so a newly selected agent opens at its latest.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  })

  const onScroll = () => {
    const el = scroller.current!
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX
  }

  return (
    <div className={styles.detail} ref={scroller} onScroll={onScroll}>
      <AgentViewContext.Provider value={{ mode: 'inline' }}>
        {items.map((c, i) => (
          <div key={'id' in c ? c.id : i} className={styles.item}>
            <Item item={c} />
          </div>
        ))}
        {agent.task?.summary && <div className={actionStyles.summary}>{agent.task.summary}</div>}
      </AgentViewContext.Provider>
    </div>
  )
}

/** The session's subagents beside the chat: one line each, and under them what the selected one did. */
export function SubagentPanel({ agents, selectedId, onSelect }: { agents: ActionItem[]; selectedId: string | undefined; onSelect(id: string): void }) {
  const selected = agents.find((a) => a.id === selectedId)
  return (
    <aside className={styles.panel} aria-label="Subagents">
      {agents.length > 0 && (
        <>
          <h2 className={styles.heading}>Subagents</h2>
          <div className={styles.entries}>
            {agents.map((a) => (
              <Entry key={a.id} agent={a} selected={a.id === selectedId} onSelect={onSelect} />
            ))}
          </div>
        </>
      )}
      {selected && <Detail key={selected.id} agent={selected} />}
    </aside>
  )
}
