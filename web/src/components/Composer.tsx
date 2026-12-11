import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { errorMessage, post } from '../api.ts'
import { sentMessages } from '../history.ts'
import { currentSuggestion } from '../suggestion.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import { ErrorLine } from '../ui/ErrorLine.tsx'
import styles from './Composer.module.css'

type SendMode = 'next' | 'now' | 'later'

const PLACEHOLDER = 'Message Claude'
const WAKE_PLACEHOLDER = 'Send a message to wake this session'

/**
 * Per-session composer state. Lives outside the component so a remount (switching streams) keeps it. Lost on reload.
 * `browsing` is true while Up and Down move through the history (see `recall`), and `recall` is the entry shown
 * (null: the empty box after the newest).
 */
type Ui = { text: string; sending: boolean; error: string | null; waking: boolean; browsing: boolean; recall: number | null }
const EMPTY: Ui = { text: '', sending: false, error: null, waking: false, browsing: false, recall: null }
/** Pressed alone, these don't end history browsing. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

const ui = new Map<string, Ui>()
const listeners = new Set<() => void>()

const getUi = (id: string): Ui => ui.get(id) ?? EMPTY
function patchUi(id: string, patch: Partial<Ui>): void {
  const next = { ...getUi(id), ...patch }
  if (next.text === '' && !next.sending && next.error === null && !next.waking && !next.browsing && next.recall === null) ui.delete(id)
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

function SessionComposer({ id }: { id: string }) {
  const state = useSennit((s) => s.sessions[id]?.state)
  const { text, sending, error, waking, browsing } = useSyncExternalStore(subscribeUi, () => getUi(id))
  const [stopping, setStopping] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const events = useSennit((s) => s.events[id])
  /** Set when Up or Down fills the box, so the cursor goes to the end of the new text once it is rendered. */
  const cursorToEnd = useRef(false)

  const asleep = state === 'asleep'
  /** A turn is running, so Stop shows and Esc stops it. */
  const running = state === 'working' || state === 'needs_you'
  /** Claude's suggested next message, offered as the placeholder of an empty box between turns. */
  const suggestion = !running && state !== 'starting' && text === '' && !browsing ? currentSuggestion(events) : null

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

  // Any edit the user makes ends history browsing (recall sets the text itself), however the text arrived: keys,
  // an IME, a drop.
  const change = (value: string) => patchUi(id, { text: value, browsing: false, recall: null })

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
      patchUi(id, { sending: false, text: after.text === sent ? '' : after.text, waking: wasAsleep && stillAsleep, browsing: false, recall: null })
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
   * History browsing: Up in an empty box starts it, and while it lasts Up and Down move through the messages sent in
   * this session (Down past the newest empties the box). Any other key, or a click, ends it; Up and Down then move the
   * cursor until the box is empty again. Returns true when it handled the key.
   */
  const recall = (key: 'ArrowUp' | 'ArrowDown'): boolean => {
    const current = getUi(id)
    if (!current.browsing && (key === 'ArrowDown' || current.text !== '')) return false
    const history = sentMessages(events)
    if (history.length === 0) return false
    const pos = current.recall ?? history.length
    const next = key === 'ArrowUp' ? Math.max(pos - 1, 0) : pos + 1
    cursorToEnd.current = true
    if (next >= history.length) patchUi(id, { text: '', recall: null, browsing: true })
    else patchUi(id, { text: history[next]!, recall: next, browsing: true })
    return true
  }

  const endBrowsing = () => {
    if (getUi(id).browsing) patchUi(id, { browsing: false, recall: null })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // keyCode 229: Safari reports the Enter that confirms an IME composition with isComposing false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const plainArrow = (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
    if (!plainArrow && !MODIFIER_KEYS.has(e.key)) endBrowsing()
    if (e.key === 'Escape') {
      if (running && !stopping) {
        e.preventDefault()
        void stop()
      }
      return
    }
    // Right arrow takes the suggestion shown in the empty box. Not Tab: that moves focus, as anywhere else.
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && suggestion !== null) {
      e.preventDefault()
      cursorToEnd.current = true
      patchUi(id, { text: suggestion })
      return
    }
    if (plainArrow) {
      if (recall(e.key as 'ArrowUp' | 'ArrowDown')) e.preventDefault()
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
          placeholder={suggestion ?? (asleep ? WAKE_PLACEHOLDER : PLACEHOLDER)}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
          onMouseDown={endBrowsing}
        />
        <Button variant="primary" onClick={() => void send('next')} disabled={empty || sending}>
          Send
        </Button>
        {running && (
          <Button onClick={() => void stop()} disabled={stopping} title="Stop (Esc)">
            Stop
          </Button>
        )}
      </div>
      {waking && asleep && <div className={styles.note}>waking up…</div>}
      {error !== null && <ErrorLine className={styles.error} message={error} onDismiss={() => patchUi(id, { error: null })} />}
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
