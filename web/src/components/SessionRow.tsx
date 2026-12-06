import { useState } from 'react'
import type { FormEvent } from 'react'
import type { SessionSummary } from '../../../shared/types.ts'
import { post } from '../api.ts'
import { selectSession } from '../sessionActions.ts'
import { useSennit } from '../store.ts'
import { StatusDot } from './StatusDot.tsx'

type Mode = 'view' | 'menu' | 'rename' | 'delete'
const MAX_ERROR_CHARS = 60

const truncate = (text: string) => (text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS - 1)}…` : text)

export function SessionRow({ session }: { session: SessionSummary }) {
  const selected = useSennit((s) => s.selectedSessionId === session.id)
  const [mode, setMode] = useState<Mode>('view')
  const [title, setTitle] = useState(session.title)
  const [error, setError] = useState<string | null>(null)

  const act = async (path: string, body: unknown) => {
    setError(null)
    try {
      await post(`/api/sessions/${encodeURIComponent(session.id)}/${path}`, body)
      setMode('view')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const rename = (e: FormEvent) => {
    e.preventDefault()
    if (title.trim() !== '') void act('rename', { title: title.trim() })
  }

  return (
    <li className={selected ? 'session selected' : 'session'}>
      <div className="row">
        <StatusDot state={session.state} />
        {mode === 'rename' ? (
          <form className="grow" onSubmit={rename}>
            <input aria-label="Session title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Escape' && setMode('view')} />
          </form>
        ) : (
          <button className="session-title grow" onClick={() => selectSession(session.id)}>
            {session.title}
          </button>
        )}
        <button className="icon-button" aria-label={`Menu for ${session.title}`} onClick={() => setMode(mode === 'menu' ? 'view' : 'menu')}>
          ⋯
        </button>
      </div>
      {session.interruptedByShutdown && <div className="muted small">interrupted when Sennit stopped</div>}
      {session.state === 'error' && session.error && (
        <div className="error-text small" title={session.error}>{truncate(session.error)}</div>
      )}
      {mode === 'menu' && (
        <div className="row">
          <button onClick={() => { setTitle(session.title); setMode('rename') }}>Rename</button>
          <button onClick={() => setMode('delete')}>Delete</button>
        </div>
      )}
      {mode === 'delete' && (
        <div className="row">
          <span>Delete this session?</span>
          <button onClick={() => void act('delete', {})}>Yes</button>
          <button onClick={() => setMode('view')}>No</button>
        </div>
      )}
      {error !== null && <div role="alert" className="error-text small">{error}</div>}
    </li>
  )
}
