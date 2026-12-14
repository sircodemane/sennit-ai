import { useEffect, useMemo, useState } from 'react'
import { errorMessage, post } from '../api.ts'
import { turnActivity } from '../activity.ts'
import { formatElapsed } from '../format.ts'
import { useSennit } from '../store.ts'
import { buildTimeline, splitUpNext } from '../timeline.ts'
import type { UserItem } from '../timeline.ts'
import { Button } from '../ui/Button.tsx'
import { ErrorLine } from '../ui/ErrorLine.tsx'
import styles from './TurnFooter.module.css'

const UP_NEXT_CHARS = 120

const oneLine = (text: string): string => {
  const first = text.split('\n')[0] ?? ''
  return first.length > UP_NEXT_CHARS ? `${first.slice(0, UP_NEXT_CHARS)}…` : first
}

/** The current time, re-read every second. Only mounted while the activity line shows, so nothing ticks when idle. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function ActivityLine({ activity, startedAt }: { activity: NonNullable<ReturnType<typeof turnActivity>>['activity']; startedAt: string }) {
  const now = useNow()
  const elapsed = formatElapsed(Math.max(0, now - Date.parse(startedAt)))
  return (
    <div className={styles.activity}>
      {activity.kind !== 'waiting' && <span className={styles.spinner} aria-hidden="true" />}
      <span className={styles.what}>
        {activity.kind === 'thinking' && 'Thinking…'}
        {activity.kind === 'writing' && 'Writing…'}
        {activity.kind === 'waiting' && 'Waiting for you'}
        {activity.kind === 'tool' && (
          <>
            <span>{`Running ${activity.tool}`}</span>
            {activity.summary !== '' && <span className={styles.summary}>{activity.summary}</span>}
          </>
        )}
      </span>
      <span className={styles.elapsed}>{elapsed}</span>
    </div>
  )
}

function UpNext({ sessionId, items }: { sessionId: string; items: UserItem[] }) {
  const [cancelling, setCancelling] = useState<Set<string>>(new Set())
  /** The last failed Cancel, and the queued message it was about. */
  const [error, setError] = useState<{ messageId: string; message: string } | null>(null)
  // Once that message has left Up next (sent, or cancelled after all), the error no longer applies.
  const shownError = error !== null && items.some((item) => item.id === error.messageId) ? error.message : null

  const cancel = async (messageId: string) => {
    setError(null)
    setCancelling((s) => new Set(s).add(messageId))
    try {
      await post(`/api/sessions/${sessionId}/cancel-message`, { messageId })
    } catch (err) {
      setError({ messageId, message: errorMessage(err) })
    } finally {
      setCancelling((s) => {
        const next = new Set(s)
        next.delete(messageId)
        return next
      })
    }
  }

  return (
    <div className={styles.upNext}>
      <div className={styles.label}>Up next</div>
      {items.map((item) => (
        <div key={item.id} className={styles.queued}>
          <div className={styles.text} title={item.text}>
            {oneLine(item.text)}
          </div>
          <Button aria-label={`Cancel queued message: ${oneLine(item.text)}`} disabled={cancelling.has(item.id)} onClick={() => void cancel(item.id)}>
            Cancel
          </Button>
        </div>
      ))}
      {shownError !== null && <ErrorLine message={shownError} onDismiss={() => setError(null)} />}
    </div>
  )
}

/** Under the conversation: what Claude is doing right now, then the messages waiting their turn. */
export function TurnFooter({ sessionId }: { sessionId: string }) {
  const state = useSennit((s) => s.sessions[sessionId]?.state)
  const openDecisions = useSennit((s) => s.sessions[sessionId]?.openDecisions ?? 0)
  const events = useSennit((s) => s.events[sessionId])

  const writing = useSennit((s) => s.drafts[sessionId] !== undefined)

  const turn = useMemo(() => (events ? turnActivity(events, openDecisions, writing) : null), [events, openDecisions, writing])
  const upNext = useMemo(() => (events ? splitUpNext(buildTimeline(events)).upNext : []), [events])

  const active = state === 'working' || state === 'starting' || state === 'needs_you'
  const showActivity = active && turn !== null
  if (!showActivity && upNext.length === 0) return null

  return (
    <div className={styles.footer}>
      {showActivity && <ActivityLine activity={turn.activity} startedAt={turn.startedAt} />}
      {upNext.length > 0 && <UpNext sessionId={sessionId} items={upNext} />}
    </div>
  )
}
