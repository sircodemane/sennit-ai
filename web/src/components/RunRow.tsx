import { useState } from 'react'
import { actionSummary, runSummary } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import actionStyles from './ActionRow.module.css'
import { ActionRow } from './ActionRow.tsx'
import styles from './AgentRow.module.css'

type RunItem = Extract<TimelineItem, { kind: 'run' }>

/** A folded run of back-to-back tool calls on one line; opens to the calls themselves. */
export function RunRow({ item }: { item: RunItem }) {
  const [open, setOpen] = useState(false)
  const waiting = item.actions.findLast((a) => !a.result)
  const summary = runSummary(item.actions)
  const text = waiting ? `${summary} · now: ${actionSummary(waiting.name, waiting.input)}` : summary
  return (
    <div className={actionStyles.action}>
      <button type="button" className={`${actionStyles.head} ${styles.head}`} aria-expanded={open} title={text} onClick={() => setOpen(!open)}>
        <span className={actionStyles.arrow} aria-hidden="true">
          {open ? '▼' : '▶'}
        </span>
        <span className={`${actionStyles.arg} ${styles.part}`}>{text}</span>
      </button>
      {open && (
        <div className={actionStyles.children}>
          {item.actions.map((a) => (
            <ActionRow item={a} key={a.id} />
          ))}
        </div>
      )}
    </div>
  )
}
