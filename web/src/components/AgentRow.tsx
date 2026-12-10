import { useContext, useState } from 'react'
import { agentInfo } from '../timeline.ts'
import type { ActionItem } from '../timeline.ts'
import actionStyles from './ActionRow.module.css'
import styles from './AgentRow.module.css'
import { AgentViewContext } from './agentView.ts'
import { Item } from './Item.tsx'

const STATUS_WORD = { done: 'done', failed: 'failed', stopped: 'stopped' } as const

/** One subagent on one line: status, description, what it is doing now (or how it ended) and its call count. */
export function AgentRow({ item }: { item: ActionItem }) {
  const view = useContext(AgentViewContext)
  const [open, setOpen] = useState(false)
  const { status, description, calls, now } = agentInfo(item)
  const panel = view.mode === 'panel'
  const selected = panel && view.selectedId === item.id
  const headClass = [actionStyles.head, styles.head, status === 'running' ? styles.running : styles.dim, status === 'failed' && styles.failed, selected && styles.selected]
    .filter(Boolean)
    .join(' ')
  const onClick = () => (view.mode === 'panel' ? view.select(item.id) : setOpen(!open))
  const aria = panel ? { 'aria-pressed': selected } : { 'aria-expanded': open }
  return (
    <div className={actionStyles.action} data-agent-id={item.id}>
      <button type="button" className={headClass} title={description} onClick={onClick} {...aria}>
        <span className={styles.dot} aria-hidden="true">
          ●
        </span>
        <span className={`${actionStyles.name} ${styles.part} ${styles.desc}`}>{description}</span>
        <span className={`${styles.part} ${styles.state}`}>{status === 'running' ? `now: ${now ?? '…'}` : STATUS_WORD[status]}</span>
        <span className={styles.calls} title="tool calls">
          {calls}
        </span>
      </button>
      {!panel && open && (
        <div className={actionStyles.children}>
          {item.children.map((c, i) => (
            <Item key={'id' in c ? c.id : i} item={c} />
          ))}
          {item.task?.summary && <div className={actionStyles.summary}>{item.task.summary}</div>}
        </div>
      )}
    </div>
  )
}
