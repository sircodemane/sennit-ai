import type { EventEnvelope } from '../../shared/types.ts'
import { errorMessage, get, post } from './api.ts'
import { showFeature } from './featureActions.ts'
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

const postViewed = (id: string): void => {
  void post(`/api/sessions/${encodeURIComponent(id)}/viewed`, {}).catch(() => undefined)
}

/** Load a session that just went on screen and tell the server it was seen. The caller has already selected it. */
export function showSession(id: string): void {
  void loadEvents(id)
  postViewed(id)
}

/**
 * Show a session: select it, load its events if needed, and tell the server it was seen. A feature's own session opens
 * inside its feature, on a pane that stays on it. (featureActions imports this module too; each only calls the other's
 * functions at call time, so the cycle is harmless at load.)
 */
export function selectSession(id: string): void {
  const workflow = useSennit.getState().sessions[id]?.workflow
  if (workflow) {
    showFeature(workflow.featureId, { kind: 'session', sessionId: id })
    return
  }
  // A plugin opened beside this session stays; any other plugin closes.
  useSennit.setState((s) => ({ selectedSessionId: id, selectedFeatureId: null, view: 'main', openPlugin: s.openPlugin?.besideSessionId === id ? s.openPlugin : null }))
  showSession(id)
}

/**
 * R20: the session on screen is being watched, so a turn that finishes there is seen. When the selected session
 * turns `done_unread` while the tab is visible, or the tab becomes visible with it `done_unread`, tell the server.
 * Returns the function that stops watching.
 */
export function watchViewed(): () => void {
  const visible = () => document.visibilityState === 'visible'
  const selectedUnread = (): string | null => {
    const { selectedSessionId: id, sessions } = useSennit.getState()
    return id !== null && sessions[id]?.state === 'done_unread' ? id : null
  }
  const unsubscribe = useSennit.subscribe((s, prev) => {
    const id = s.selectedSessionId
    if (id === null || s.sessions[id]?.state !== 'done_unread') return
    // Only a finish in the session already on screen: selecting one posts /viewed itself (selectSession).
    if (prev.selectedSessionId !== id || prev.sessions[id]?.state === 'done_unread') return
    if (visible()) postViewed(id)
  })
  const onVisibility = () => {
    const id = selectedUnread()
    if (id !== null && visible()) postViewed(id)
  }
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', onVisibility)
  }
}
