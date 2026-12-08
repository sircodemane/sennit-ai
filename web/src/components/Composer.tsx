import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { errorMessage, post } from '../api.ts'
import { sentMessages } from '../history.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import styles from './Composer.module.css'

type SendMode = 'next' | 'now' | 'later'

const PLACEHOLDER = 'Message Claude'
const WAKE_PLACEHOLDER = 'Send a message to wake this session'

/**
 * Per-session composer state. Lives outside the component so a remount (switching streams) keeps it. Lost on reload.
 * `recall` is the history entry shown after Up (null: the draft), and `stash` the draft kept aside meanwhile.
 */
type Ui = { text: string; sending: boolean; error: string | null; waking: boolean; recall: number | null; stash: string }
const EMPTY: Ui = { text: '', sending: false, error: null, waking: false, recall: null, stash: '' }

const ui = new Map<string, Ui>()
const listeners = new Set<() => void>()

const getUi = (id: string): Ui => ui.get(id) ?? EMPTY
function patchUi(id: string, patch: Partial<Ui>): void {
  const next = { ...getUi(id), ...patch }
  if (next.text === '' && !next.sending && next.error === null && !next.waking && next.recall === null && next.stash === '') ui.delete(id)
  else ui.set(id, next)
  for (const l of [...listeners]) l()
}
const subscribeUi = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

// "waking up…" ends as soon as the session is no longer asleep, mounted or not.
useSennit.subscribe((s) => {
  for (const [id, u] of ui) if (u.waking && s.sessions[id]?.state !== 'asleep') patchUi(id, { waking: false })
})

/** For tests: forget every session's composer state. */
export const resetDrafts = (): void => {
  ui.clear()
  for (const l of [...listeners]) l()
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
    <span className={styles.menu} ref={root} onKeyDown={onKeyDown}>
      <Button ref={toggle} variant="plain" aria-label="More send options" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        ⋯
      </Button>
      {open && (
        <div role="menu" className={styles.popover}>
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
  const { text, sending, error, waking } = useSyncExternalStore(subscribeUi, () => getUi(id))
  const [stopping, setStopping] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const events = useSennit((s) => s.events[id])
  /** Set when Up or Down fills the box, so the cursor goes to the end of the new text once it is rendered. */
  const cursorToEnd = useRef(false)

  const asleep = state === 'asleep'

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`
    if (cursorToEnd.current) {
      cursorToEnd.current = false
      el.setSelectionRange(text.length, text.length)
    }
  }, [text])

  const change = (value: string) => patchUi(id, { text: value })

  const send = async (mode: SendMode) => {
    const current = getUi(id)
    if (current.sending || current.text.trim() === '') return
    const sent = current.text
    const wasAsleep = useSennit.getState().sessions[id]?.state === 'asleep'
    patchUi(id, { sending: true, error: null })
    try {
      await post(`/api/sessions/${id}/send`, { text: sent, mode })
      // Keep anything typed while the send was in flight.
      const after = getUi(id)
      const stillAsleep = useSennit.getState().sessions[id]?.state === 'asleep'
      patchUi(id, { sending: false, text: after.text === sent ? '' : after.text, waking: wasAsleep && stillAsleep, recall: null, stash: '' })
    } catch (err) {
      patchUi(id, { sending: false, error: errorMessage(err) })
    }
  }

  const stop = async () => {
    setStopping(true)
    patchUi(id, { error: null })
    try {
      await post(`/api/sessions/${id}/interrupt`)
    } catch (err) {
      patchUi(id, { error: errorMessage(err) })
    } finally {
      setStopping(false)
    }
  }

  /**
   * Up on the first line goes back through the messages sent in this session; Down on the last line goes forward, and
   * past the newest brings back the draft. Anywhere else they move the cursor. An edit to a recalled message is dropped
   * on moving to another entry.
   */
  const recall = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = e.currentTarget
    const current = getUi(id)
    const history = sentMessages(events)
    const pos = current.recall ?? history.length
    let next: number
    if (e.key === 'ArrowUp') {
      if (el.value.slice(0, el.selectionStart).includes('\n') || pos === 0) return false
      next = pos - 1
    } else {
      if (current.recall === null || el.value.slice(el.selectionEnd).includes('\n')) return false
      next = pos + 1
    }
    cursorToEnd.current = true
    if (next >= history.length) patchUi(id, { text: current.stash, recall: null, stash: '' })
    else patchUi(id, { text: history[next]!, recall: next, stash: current.recall === null ? current.text : current.stash })
    return true
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // keyCode 229: Safari reports the Enter that confirms an IME composition with isComposing false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (recall(e)) e.preventDefault()
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    void send('next')
  }

  const empty = text.trim() === ''
  return (
    <div className={styles.composer}>
      <div className={styles.box}>
        <textarea
          ref={area}
          aria-label="Message"
          rows={1}
          value={text}
          placeholder={asleep ? WAKE_PLACEHOLDER : PLACEHOLDER}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button variant="primary" onClick={() => void send('next')} disabled={empty || sending}>
          Send
        </Button>
        <SendMenu disabled={empty || sending} onPick={(mode) => void send(mode)} />
        {(state === 'working' || state === 'needs_you') && (
          <Button onClick={() => void stop()} disabled={stopping}>
            Stop
          </Button>
        )}
      </div>
      {waking && asleep && <div className={styles.note}>waking up…</div>}
      {error !== null && (
        <div className={styles.error} role="alert">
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
