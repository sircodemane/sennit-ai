import type { EventEnvelope } from '../../shared/types.ts'
import { errorMessage, get, post } from './api.ts'
import { useSennit } from './store.ts'

const bySeq = (a: EventEnvelope, b: EventEnvelope) => a.seq - b.seq

/** Union of two event lists: one entry per `seq`, in `seq` order. */
export function mergeEvents(a: EventEnvelope[], b: EventEnvelope[]): EventEnvelope[] {
  const seen = new Map<number, EventEnvelope>()
  for (const e of [...a, ...b]) if (!seen.has(e.seq)) seen.set(e.seq, e)
  return [...seen.values()].sort(bySeq)
}

/** The newest load per session: a load that is no longer the current one must not touch the store or report. */
const currentLoad = new Map<string, symbol>()

/**
 * Load a session's log into the store if it is not loaded. `events[id]` becomes `[]` first, so live events that arrive
 * while the request is out are buffered there; the fetched log is then merged with them. A failure is reported to
 * `onError` and the session is left unloaded. If a snapshot clears the store and a newer load starts, the older one is ignored.
 */
export async function loadEvents(id: string, onError?: (message: string) => void): Promise<void> {
  if (useSennit.getState().events[id] !== undefined) return
  const token = Symbol(id)
  currentLoad.set(id, token)
  useSennit.setState((s) => ({ events: { ...s.events, [id]: [] }, loading: { ...s.loading, [id]: true } }))
  const isCurrent = () => currentLoad.get(id) === token
  // Only the current load clears the flag: a newer load for the same session owns it.
  const done = (s: ReturnType<typeof useSennit.getState>) => {
    const { [id]: _loading, ...loading } = s.loading
    return { loading }
  }
  try {
    const fetched = await get<EventEnvelope[]>(`/api/sessions/${encodeURIComponent(id)}/events`)
    if (!isCurrent()) return
    currentLoad.delete(id)
    useSennit.setState((s) => {
      const buffered = s.events[id]
      // undefined: the session was removed or a snapshot cleared the buffer; the next load starts over.
      return buffered === undefined ? done(s) : { ...done(s), events: { ...s.events, [id]: mergeEvents(fetched, buffered) } }
    })
  } catch (err) {
    if (!isCurrent()) return
    currentLoad.delete(id)
    // Report before unloading, so a watcher that sees the events vanish already knows why.
    onError?.(errorMessage(err))
    useSennit.setState((s) => {
      const { [id]: _failed, ...rest } = s.events
      return { ...done(s), events: rest }
    })
  }
}

/** Show a session: select it, load its events if needed, and tell the server it was seen. */
export function selectSession(id: string): void {
  useSennit.setState({ selectedSessionId: id, view: 'main' })
  void loadEvents(id)
  void post(`/api/sessions/${encodeURIComponent(id)}/viewed`, {}).catch(() => undefined)
}
