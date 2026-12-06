import { useState } from 'react'
import { post } from '../api.ts'
import { useSennit } from '../store.ts'

/** One line above the regions when Claude Code or the store needs attention; nothing when all is well. */
export function HealthStrip() {
  const health = useSennit((s) => s.health)
  const [busy, setBusy] = useState(false)
  if (!health) return null

  const claudeOk = health.claude.status === 'ok'
  const writable = health.store.writable
  if (claudeOk && writable) return null

  const messages: string[] = []
  if (!claudeOk) messages.push(health.claude.message)
  if (!writable) messages.push(`Sennit cannot write to its folder (${health.store.path}), so changes will not be saved.`)

  const check = async () => {
    setBusy(true)
    try {
      await post('/api/health/refresh')
    } catch {
      // the strip stays; the next health event or click tries again
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="health-strip" role="alert">
      <span className="health-message">{messages.join(' ')}</span>
      <button type="button" onClick={() => void check()} disabled={busy}>
        Check again
      </button>
    </div>
  )
}
