import { useSennit } from '../store.ts'
import { Badge } from '../ui/Badge.tsx'
import { DecisionCard } from './DecisionCard.tsx'
import styles from './Inbox.module.css'

/** Every open decision across all sessions, oldest first (the server's order). */
export function Inbox() {
  const decisions = useSennit((s) => s.decisions)
  return (
    <aside className={styles.inbox} data-region="inbox" aria-label="Needs you">
      <h2 className={styles.title}>
        Needs you <Badge count={decisions.length} />
      </h2>
      {decisions.length === 0 && <p className={styles.empty}>Nothing needs you right now.</p>}
      {decisions.map((d) => (
        <DecisionCard key={d.id} decision={d} />
      ))}
    </aside>
  )
}
