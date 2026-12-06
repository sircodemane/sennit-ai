import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { errorMessage, post } from '../api.ts'
import { useSennit } from '../store.ts'
import { buildTimeline } from '../timeline.ts'

type SendMode = 'next' | 'now' | 'later'

const CHIP_CHARS = 40
const WAKE_PLACEHOLDER = 'Send a message to wake this session'

/** Typed-but-unsent text per session, so switching streams keeps it. Lost on reload. */
const drafts = new Map<string, string>()

/** For tests: forget every draft. */
export const resetDrafts = (): void => drafts.clear()

const chipLabel = (text: string): string => {
  const first = text.split('\n')[0] ?? ''
  return first.length > CHIP_CHARS ? `${first.slice(0, CHIP_CHARS)}…` : first
}

function QueuedChips({ sessionId }: { sessionId: string }) {
  const events = useSennit((s) => s.events[sessionId])
  const queued = useMemo(
    () => (events ? buildTimeline(events).flatMap((it) => (it.kind === 'user' && it.queue === 'queued' ? [it] : [])) : []),
    [events],
  )
  const [cancelling, setCancelling] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)

  if (queued.length === 0 && error === null) return null

  const cancel = async (messageId: string) => {
    setError(null)
    setCancelling((s) => new Set(s).add(messageId))
    try {
      await post(`/api/sessions/${sessionId}/cancel-message`, { messageId })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setCancelling((s) => {
        const next = new Set(s)
        next.delete(messageId)
        return next
      })
    }
  }

  return (
    <div className="composer-chips">
      {queued.map((q) => (
        <span key={q.id} className="chip">
          <span title={q.text}>{chipLabel(q.text)}</span>
          <button type="button" aria-label={`Cancel queued message: ${chipLabel(q.text)}`} disabled={cancelling.has(q.id)} onClick={() => void cancel(q.id)}>
            ×
          </button>
        </span>
      ))}
      {error !== null && (
        <span className="error-text small" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

function SendMenu({ disabled, onPick }: { disabled: boolean; onPick: (mode: SendMode) => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    const outside = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      toggle.current?.focus()
    }
  }

  const pick = (mode: SendMode) => {
    setOpen(false)
    onPick(mode)
  }

  return (
    <span className="send-menu" ref={root} onKeyDown={onKeyDown}>
      <button ref={toggle} type="button" aria-label="More send options" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        ⋯
      </button>
      {open && (
        <div role="menu" className="send-menu-popover">
          <button type="button" role="menuitem" onClick={() => pick('now')}>
            Interrupt and send
          </button>
          <button type="button" role="menuitem" onClick={() => pick('later')}>
            Send after this turn
          </button>
        </div>
      )}
    </span>
  )
}

function SessionComposer({ id }: { id: string }) {
  const state = useSennit((s) => s.sessions[id]?.state)
  const [text, setText] = useState(() => drafts.get(id) ?? '')
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [waking, setWaking] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)

  const asleep = state === 'asleep'
  useEffect(() => {
    if (!asleep) setWaking(false)
  }, [asleep])

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`
  }, [text])

  const change = (value: string) => {
    drafts.set(id, value)
    setText(value)
  }

  const send = async (mode: SendMode) => {
    if (sendingRef.current || text.trim() === '') return
    const sent = text
    sendingRef.current = true
    setSending(true)
    setError(null)
    try {
      await post(`/api/sessions/${id}/send`, { text: sent, mode })
      // Keep anything typed while the send was in flight.
      if (drafts.get(id) === sent) {
        drafts.delete(id)
        setText('')
      }
      if (asleep) setWaking(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const stop = async () => {
    setStopping(true)
    setError(null)
    try {
      await post(`/api/sessions/${id}/interrupt`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setStopping(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    void send('next')
  }

  const empty = text.trim() === ''
  return (
    <div className="composer">
      <QueuedChips sessionId={id} />
      <div className="composer-row">
        <textarea
          ref={area}
          aria-label="Message"
          rows={1}
          value={text}
          placeholder={asleep ? WAKE_PLACEHOLDER : 'Message'}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" onClick={() => void send('next')} disabled={empty || sending}>
          Send
        </button>
        <SendMenu disabled={empty || sending} onPick={(mode) => void send(mode)} />
        {(state === 'working' || state === 'needs_you') && (
          <button type="button" onClick={() => void stop()} disabled={stopping}>
            Stop
          </button>
        )}
      </div>
      {waking && asleep && <div className="muted small">waking up…</div>}
      {error !== null && (
        <div className="error-text small" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

/** Message box under the conversation. Reads the store; renders nothing without a session or after a quit. */
export function Composer() {
  const id = useSennit((s) => s.selectedSessionId)
  const exists = useSennit((s) => id !== null && id in s.sessions)
  const stopped = useSennit((s) => s.stopped)
  if (id === null || !exists || stopped) return null
  return <SessionComposer key={id} id={id} />
}
