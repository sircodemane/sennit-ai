import { useState } from 'react'
import { post } from '../api.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import styles from './HealthStrip.module.css'

/** "Check again": asks the server to re-run the health check (the result arrives as a `health` event). */
export function useHealthCheck() {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const check = async () => {
    setBusy(true)
    setFailed(false)
    try {
      await post('/api/health/refresh')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return { busy, failed, check }
}

/** One line above the regions when Claude Code or the store needs attention; nothing when all is well. */
export function HealthStrip() {
  const health = useSennit((s) => s.health)
  const { busy, failed, check } = useHealthCheck()
  if (!health) return null

  // "Newer than tested" still runs, so it is not worth a strip; Settings shows that note.
  const claudeOk = health.claude.status === 'ok' || health.claude.status === 'newer'
  const writable = health.store.writable
  if (claudeOk && writable) return null

  const messages: string[] = []
  if (!claudeOk) messages.push(health.claude.message)
  if (!writable) messages.push(`Sennit cannot write to its folder (${health.store.path}), so changes will not be saved.`)

  return (
    <div className={styles.strip} role="alert">
      <span>
        {messages.join(' ')}
        {failed && ' The check failed; try again.'}
      </span>
      <Button onClick={() => void check()} disabled={busy}>
        Check again
      </Button>
    </div>
  )
}
