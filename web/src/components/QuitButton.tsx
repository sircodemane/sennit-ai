import { useState } from 'react'
import { ApiError, post } from '../api.ts'
import { markStopped, useSennit } from '../store.ts'

const BUSY_STATES = ['starting', 'working', 'needs_you']

/** Quit; when sessions are working the server answers 409 and we ask before re-posting with `confirm: true`. */
export function QuitButton() {
  const working = useSennit((s) => Object.values(s.sessions).filter((x) => BUSY_STATES.includes(x.state)).length)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const quit = async (confirm: boolean) => {
    setError(null)
    try {
      await post('/api/quit', confirm ? { confirm: true } : {})
      markStopped()
    } catch (err) {
      if (!confirm && err instanceof ApiError && err.status === 409) setAsking(true)
      else setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (asking) {
    return (
      <div className="inline-form" role="alertdialog" aria-label="Quit Sennit">
        <span>{working} sessions are working. Stop them and quit?</span>
        <div className="row">
          <button onClick={() => void quit(true)}>Stop and quit</button>
          <button onClick={() => setAsking(false)}>Cancel</button>
        </div>
        {error !== null && <div role="alert" className="error-text">{error}</div>}
      </div>
    )
  }
  return (
    <>
      <button onClick={() => void quit(false)}>Quit</button>
      {error !== null && <div role="alert" className="error-text">{error}</div>}
    </>
  )
}
