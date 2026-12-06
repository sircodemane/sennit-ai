import { useCallback, useEffect, useState } from 'react'
import { loadEvents } from './sessionActions.ts'
import { useSennit } from './store.ts'

/**
 * Keeps the session's events loaded (again after a reconnect snapshot clears them). A failed load is not retried
 * on its own: `retry` tries again. Returns the events, or undefined while not loaded.
 */
export function useSessionEvents(id: string | null) {
  const events = useSennit((s) => (id === null ? undefined : s.events[id]))
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null)
  const loading = useSennit((s) => id !== null && s.loading[id] === true)
  const loaded = events !== undefined
  const error = failed !== null && failed.id === id ? failed.message : null

  useEffect(() => {
    if (id === null || loaded || error !== null) return
    void loadEvents(id, (message) => setFailed({ id, message }))
  }, [id, loaded, error])

  // A stale error for another session must not come back when switching back to it.
  useEffect(() => setFailed((f) => (f !== null && f.id !== id ? null : f)), [id])

  const retry =useCallback(() => setFailed(null), [])
  return { events, loading, error, retry }
}
