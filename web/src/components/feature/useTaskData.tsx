import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { errorMessage, get } from '../../api.ts'
import { Button } from '../../ui/Button.tsx'
import styles from './FeatureScreen.module.css'

type State<T> = { loading: true } | { loading: false; data: T } | { loading: false; error: string }

/**
 * Fetches `/api/features/:id/tasks/:taskId/<what>` and refetches when `version` changes. Returns what to show while
 * loading or on error (with Try again), or null once `data` is ready.
 */
export function useTaskData<T>(featureId: string, taskId: string, what: string, version: string): { data?: T; status: ReactNode } {
  const [state, setState] = useState<State<T>>({ loading: true })
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    let stale = false
    setState({ loading: true })
    get<T>(`/api/features/${encodeURIComponent(featureId)}/tasks/${encodeURIComponent(taskId)}/${what}`).then(
      (data) => !stale && setState({ loading: false, data }),
      (err: unknown) => !stale && setState({ loading: false, error: errorMessage(err) }),
    )
    return () => {
      stale = true
    }
  }, [featureId, taskId, what, version, attempt])

  if (state.loading) return { status: <div className={styles.status}>Loading…</div> }
  if ('error' in state) {
    return {
      status: (
        <div className={styles.status} role="alert">
          <p className={styles.errorText}>{state.error}</p>
          <Button onClick={retry}>Try again</Button>
        </div>
      ),
    }
  }
  return { data: state.data, status: null }
}
