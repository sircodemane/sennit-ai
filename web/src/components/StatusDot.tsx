import type { SessionState } from '../../../shared/types.ts'
import styles from './StatusDot.module.css'

export const STATE_LABELS: Record<SessionState | 'waiting', string> = {
  waiting: 'waiting',
  working: 'working',
  needs_you: 'needs you',
  done_unread: 'done (unread)',
  idle: 'idle',
  asleep: 'asleep',
  starting: 'starting',
  error: 'error',
}

/** A coloured dot that also carries its meaning as text (title and accessible name). */
export function StatusDot({ state }: { state: SessionState | 'waiting' }) {
  const label = STATE_LABELS[state]
  return <span className={`${styles.dot} ${styles[state]}`} role="img" aria-label={label} title={label} />
}
