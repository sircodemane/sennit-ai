import { useSennit } from '../store.ts'

/** Placeholder: Task 16 replaces this with the grouped stream list. */
export function StreamList() {
  const count = useSennit((s) => Object.keys(s.sessions).length)
  return (
    <aside className="rail" aria-label="Streams">
      <h2 className="region-title">Streams</h2>
      <p className="muted">{count === 0 ? 'No streams yet.' : `${count} stream${count === 1 ? '' : 's'}`}</p>
    </aside>
  )
}
