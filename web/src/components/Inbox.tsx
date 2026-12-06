import { useSennit } from '../store.ts'
import { DecisionCard } from './DecisionCard.tsx'

/** Every open decision across all sessions, oldest first (the server's order). */
export function Inbox() {
  const decisions = useSennit((s) => s.decisions)
  return (
    <aside className="inbox" aria-label="Needs you">
      <h2 className="region-title">Needs you{decisions.length > 0 ? ` · ${decisions.length}` : ''}</h2>
      {decisions.length === 0 && <p className="muted">Nothing needs you.</p>}
      {decisions.map((d) => (
        <DecisionCard key={d.id} decision={d} />
      ))}
    </aside>
  )
}
