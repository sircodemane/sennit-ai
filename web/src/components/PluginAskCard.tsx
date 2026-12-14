import { useState } from 'react'
import type { PluginAsk } from '../../../shared/plugins.ts'
import { errorMessage, post } from '../api.ts'
import { Button } from '../ui/Button.tsx'
import styles from './DecisionCard.module.css'

/**
 * One plugin ask: "<name> wants to <what>" with Allow once, Always allow (hidden when the ask doesn't allow it, as for a
 * hook write) and Deny. It is in the plugin's ask strip and in Needs you; `onOpen` makes the plugin's name a button
 * that opens the plugin (Needs you passes it).
 */
export function PluginAskCard({ ask, onOpen }: { ask: PluginAsk; onOpen?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answer = async (allow: boolean, always: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await post(`/api/plugin-asks/${ask.id}/answer`, { allow, always })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.card} data-plugin-ask={ask.id}>
      <div className={styles.kind}>
        {onOpen ? (
          <button type="button" className={styles.session} onClick={onOpen}>{ask.pluginName}</button>
        ) : (
          ask.pluginName
        )}
        {' wants to '}
        {ask.what}
      </div>
      {ask.detail !== null && <div className={styles.note}>{ask.detail}</div>}
      <div className={styles.btns}>
        <Button variant="primary" disabled={busy} onClick={() => void answer(true, false)}>Allow once</Button>
        {ask.allowAlways && <Button disabled={busy} onClick={() => void answer(true, true)}>Always allow</Button>}
        <Button disabled={busy} onClick={() => void answer(false, false)}>Deny</Button>
      </div>
      {error !== null && <div className={styles.error} role="alert">{error}</div>}
    </div>
  )
}
