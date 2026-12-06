import { useSennit } from '../store.ts'

/** Placeholder: Task 19 replaces this with the decision cards. */
export function Inbox() {
  const count = useSennit((s) => s.decisions.length)
  return (
    <aside className="inbox" aria-label="Needs you">
      <h2 className="region-title">Needs you{count > 0 ? ` · ${count}` : ''}</h2>
      {count === 0 && <p className="muted">Nothing is waiting for you.</p>}
    </aside>
  )
}
