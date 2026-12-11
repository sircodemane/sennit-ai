import { useState } from 'react'
import type { FormEvent } from 'react'
import type { SessionSummary } from '../../../shared/types.ts'
import { errorMessage, post } from '../api.ts'
import { selectSession } from '../sessionActions.ts'
import { sessionLine } from '../sessionLine.ts'
import { useSennit } from '../store.ts'
import { Badge } from '../ui/Badge.tsx'
import { Button } from '../ui/Button.tsx'
import { useMinuteClock } from '../useMinuteClock.ts'
import { StatusDot } from './StatusDot.tsx'
import styles from './SessionRow.module.css'

type Mode = 'view' | 'menu' | 'rename' | 'delete'

export function SessionRow({ session }: { session: SessionSummary }) {
  const selected = useSennit((s) => s.selectedSessionId === session.id)
  const decisions = useSennit((s) => s.decisions)
  const now = useMinuteClock()
  const [mode, setMode] = useState<Mode>('view')
  const [title, setTitle] = useState(session.title)
  const [error, setError] = useState<string | null>(null)

  const act = async (path: string, body: unknown) => {
    setError(null)
    try {
      await post(`/api/sessions/${encodeURIComponent(session.id)}/${path}`, body)
      setMode('view')
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const rename = (e: FormEvent) => {
    e.preventDefault()
    if (title.trim() !== '') void act('rename', { title: title.trim() })
  }

  const hot = session.state === 'needs_you' || session.state === 'done_unread'
  const openDecisions = decisions.filter((d) => d.sessionId === session.id)
  const line = sessionLine(session, openDecisions, now)

  return (
    <li className={selected ? `${styles.row} ${styles.selected}` : styles.row}>
      <StatusDot state={session.state} />
      {mode === 'rename' ? (
        <form className={styles.rename} onSubmit={rename}>
          <input aria-label="Session title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Escape' && setMode('view')} />
        </form>
      ) : (
        // The title button covers the whole row (styles.title::after), so it carries the error tooltip the cover hides on the line.
        <button className={hot ? `${styles.title} ${styles.hot}` : styles.title} title={session.state === 'error' ? session.error : undefined} onClick={() => selectSession(session.id)}>
          {session.title}
        </button>
      )}
      <Badge count={session.openDecisions} />
      <button className={styles.menuButton} aria-label={`Menu for ${session.title}`} onClick={() => setMode(mode === 'menu' ? 'view' : 'menu')}>
        ⋯
      </button>
      <div className={styles.line}>{line}</div>
      {mode === 'menu' && (
        <div className={styles.actions}>
          <Button onClick={() => { setTitle(session.title); setMode('rename') }}>Rename</Button>
          <Button onClick={() => setMode('delete')}>Delete</Button>
        </div>
      )}
      {mode === 'delete' && (
        <div className={styles.actions}>
          <span>Delete this session?</span>
          <Button variant="primary" onClick={() => void act('delete', {})}>Yes</Button>
          <Button onClick={() => setMode('view')}>No</Button>
        </div>
      )}
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </li>
  )
}
