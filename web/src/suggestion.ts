import type { EventEnvelope } from '../../shared/types.ts'

/**
 * Claude's suggested next message, if it still applies: the latest `suggestion` event, unless a message was sent or a
 * turn started after it. Null otherwise.
 */
export function currentSuggestion(events: EventEnvelope[] | undefined): string | null {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
    const e = events![i]!.event
    if (e.type === 'suggestion') return e.text
    if (e.type === 'user.message' || (e.type === 'state' && e.state === 'running')) return null
  }
  return null
}
