import { ApiError, UNREACHABLE } from '../api.ts'
import type { post as apiPost } from '../api.ts'
import type { State } from '../store.ts'

type Open = State['openPlugin']

export type AnnounceOptions = {
  post: typeof apiPost
  current(): Open
  subscribe(listener: () => void): () => void
}

const same = (a: Open, b: Open): boolean =>
  a === b || (a !== null && b !== null && a.pluginId === b.pluginId && a.projectId === b.projectId && a.besideSessionId === b.besideSessionId)

/**
 * Tells the server which plugin this page has open: on every change (compared by value) and on every `connected()`,
 * since the server forgets a page whose stream closed. A refused announcement (409: no stream yet) is ignored; the
 * next `connected()` sends it again.
 */
export function startAnnouncing(o: AnnounceOptions): { connected(): void; stop(): void } {
  let last = o.current()
  let stopped = false
  let inFlight = false
  let again = false

  // Never refused for a reason worth reporting: 409 means no stream yet and a network failure means no server;
  // the next connected() sends again.
  const report = (err: unknown) => {
    if (err instanceof ApiError && err.status === 409) return
    if (err instanceof Error && err.message === UNREACHABLE) return
    console.error('Could not tell Sennit which plugin is open:', err)
  }

  // One post at a time, so an older value can never arrive after a newer one; changes meanwhile coalesce into one
  // follow-up carrying the latest value.
  const send = () => {
    if (stopped) return
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    again = false
    const sent = o.current()
    o.post('/api/page/plugin', { open: sent })
      .catch(report)
      .finally(() => {
        inFlight = false
        if (stopped) return
        if (again || !same(o.current(), sent)) send()
      })
  }

  const unsubscribe = o.subscribe(() => {
    const now = o.current()
    if (same(now, last)) return
    last = now
    send()
  })
  return {
    connected: () => {
      last = o.current()
      send()
    },
    stop: () => {
      stopped = true
      unsubscribe()
    },
  }
}
