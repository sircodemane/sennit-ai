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
  const send = () => {
    o.post('/api/page/plugin', { open: last }).catch(() => {})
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
    stop: unsubscribe,
  }
}
