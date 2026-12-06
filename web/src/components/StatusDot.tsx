import type { SessionState } from '../../../shared/types.ts'

export const STATE_LABELS: Record<SessionState, string> = {
  working: 'working',
  needs_you: 'needs you',
  done_unread: 'done (unread)',
  idle: 'idle',
  asleep: 'asleep',
  starting: 'starting',
  error: 'error',
}

/** A coloured dot that also carries its meaning as text (title and accessible name). */
export function StatusDot({ state }: { state: SessionState }) {
  const label = STATE_LABELS[state]
  return <span className={`dot dot-${state}`} role="img" aria-label={label} title={label} />
}
