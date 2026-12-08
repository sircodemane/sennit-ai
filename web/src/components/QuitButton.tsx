import { useState } from 'react'
import { ApiError, errorMessage, post } from '../api.ts'
import { markStopped, useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import styles from './forms.module.css'

const BUSY_STATES = ['starting', 'working', 'needs_you']

const serverCount = (body: unknown): number | null =>
  typeof body === 'object' && body !== null && 'working' in body && typeof body.working === 'number' ? body.working : null

/** Quit; when sessions are working the server answers 409 and we ask before re-posting with `confirm: true`. */
export function QuitButton() {
  const storeCount = useSennit((s) => Object.values(s.sessions).filter((x) => BUSY_STATES.includes(x.state)).length)
  // The server's own count (from the 409 body); the store's is only a fallback.
  const [asking, setAsking] = useState<{ working: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const quit = async (confirm: boolean) => {
    setError(null)
    try {
      await post('/api/quit', confirm ? { confirm: true } : {})
      markStopped()
    } catch (err) {
      if (!confirm && err instanceof ApiError && err.status === 409) setAsking({ working: serverCount(err.body) ?? storeCount })
      else setError(errorMessage(err))
    }
  }

  if (asking !== null) {
    return (
      <div className={styles.form} role="alertdialog" aria-label="Quit Sennit">
        <span>{asking.working} sessions are working. Stop them and quit?</span>
        <div className={styles.row}>
          <Button variant="primary" onClick={() => void quit(true)}>Stop and quit</Button>
          <Button onClick={() => setAsking(null)}>Cancel</Button>
        </div>
        {error !== null && <div role="alert" className={styles.error}>{error}</div>}
      </div>
    )
  }
  return (
    <>
      <Button variant="plain" onClick={() => void quit(false)}>Quit</Button>
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </>
  )
}
