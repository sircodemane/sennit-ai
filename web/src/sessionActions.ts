import type { EventEnvelope } from '../../shared/types.ts'
import { get, post } from './api.ts'
import { useSennit } from './store.ts'

const bySeq = (a: EventEnvelope, b: EventEnvelope) => a.seq - b.seq

/** Union of two event lists: one entry per `seq`, in `seq` order. */
export function mergeEvents(a: EventEnvelope[], b: EventEnvelope[]): EventEnvelope[] {
  const seen = new Map<number, EventEnvelope>()
  for (const e of [...a, ...b]) if (!seen.has(e.seq)) seen.set(e.seq, e)
  return [...seen.values()].sort(bySeq)
}

/**
 * Load a session's log into the store if it is not loaded. `events[id]` becomes `[]` first, so live events that arrive
 * while the request is out are buffered there; the fetched log is then merged with them. A failure is reported to `onError` and the session is left unloaded.
 */
export async function loadEvents(id: string, onError?: (message: string) => void): Promise<void> {
  if (useSennit.getState().events[id] !== undefined) return
  useSennit.setState((s) => ({ events: { ...s.events, [id]: [] } }))
  try {
    const fetched = await get<EventEnvelope[]>(`/api/sessions/${encodeURIComponent(id)}/events`)
    useSennit.setState((s) => {
      const buffered = s.events[id]
      // undefined: the session was removed, or a reconnect snapshot cleared the buffer meanwhile; a later load starts over.
      return buffered === undefined ? {} : { events: { ...s.events, [id]: mergeEvents(fetched, buffered) } }
    })
  } catch (err) {
    // Report before unloading, so a watcher that sees the events vanish already knows why.
    onError?.(err instanceof Error ? err.message : String(err))
    useSennit.setState((s) => {
      const { [id]: _failed, ...rest } = s.events
      return { events: rest }
    })
  }
}

/** Show a session: select it, load its events if needed, and tell the server it was seen. */
export function selectSession(id: string): void {
  useSennit.setState({ selectedSessionId: id, view: 'main' })
  void loadEvents(id)
  void post(`/api/sessions/${encodeURIComponent(id)}/viewed`, {}).catch(() => undefined)
}
