import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { errorMessage, post } from '../api.ts'
import { shownAgents } from '../subagents.ts'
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

type PanelProps = {
  agents: ActionItem[]
  selectedId: string | undefined
  sessionId: string
  cleared: Set<string>
  onSelect(id: string): void
  /** Given in the middle range, where the panel is opened and closed: a header with × always, and Esc closes it. */
  onClose?: () => void
}

/** Where Esc belongs to the field (clearing, cancelling a pick), not to the panel. */
const editable = (el: EventTarget): boolean =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLSelectElement ||
  // The selector rather than isContentEditable, which jsdom lacks; it matches inside an editable element too.
  (el instanceof HTMLElement && el.closest('[contenteditable]:not([contenteditable="false"])') !== null)

/** The session's subagents beside the chat: running ones, then the finished under a fold, and under them what the selected one did. */
export function SubagentPanel({ agents, selectedId, sessionId, cleared, onSelect, onClose }: PanelProps) {
  const [finishedOpen, setFinishedOpen] = useState(false)
  const [clearError, setClearError] = useState<string>()
  const shown = useMemo(() => shownAgents(agents, cleared), [agents, cleared])
  const running = shown.filter((a) => agentInfo(a).status === 'running')
  const finished = shown.filter((a) => agentInfo(a).status !== 'running')
  const selected = shown.find((a) => a.id === selectedId)
  const entry = (a: ActionItem) => <Entry key={a.id} agent={a} selected={a.id === selectedId} onSelect={onSelect} />
  const clear = () => {
    setClearError(undefined)
    post(`/api/sessions/${sessionId}/tasks/clear-finished`).catch((err) => setClearError(errorMessage(err)))
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (!onClose || e.key !== 'Escape' || e.defaultPrevented || editable(e.target)) return
    e.preventDefault()
    onClose()
  }
  const heading = <h2 className={styles.heading}>Subagents</h2>
  return (
    <aside className={styles.panel} aria-label="Subagents" onKeyDown={onKeyDown}>
      {onClose && (
        <div className={styles.header}>
          {heading}
          <button type="button" className={styles.close} aria-label="Close subagents" onClick={onClose}>
            ×
          </button>
        </div>
      )}
      {shown.length > 0 && (
        <>
          {!onClose && heading}
          <div className={styles.entries}>
            {running.map(entry)}
            {finished.length > 0 && (
              <>
                <div className={styles.fold}>
                  <button type="button" className={styles.toggle} aria-expanded={finishedOpen} onClick={() => setFinishedOpen(!finishedOpen)}>
                    <span aria-hidden="true">{finishedOpen ? '▾' : '▸'}</span>
                    <span>{`Finished (${finished.length})`}</span>
                  </button>
                  <button type="button" className={styles.link} onClick={clear}>
                    Clear
                  </button>
                </div>
                {clearError && (
                  <div className={styles.clearError} title={clearError}>
                    {clearError}
                  </div>
                )}
                {finishedOpen && finished.map(entry)}
              </>
            )}
          </div>
        </>
      )}
      {selected && <Detail key={selected.id} agent={selected} />}
    </aside>
  )
}
