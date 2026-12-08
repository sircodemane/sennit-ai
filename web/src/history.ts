import type { EventEnvelope } from '../../shared/types.ts'

/**
 * The messages sent in a session, oldest first, for Up and Down in the message box. Every send mode counts, and so
 * does a message cancelled before it ran. A repeated id is one message, with its latest text, and two identical
 * messages in a row show once.
 */
export function sentMessages(events: EventEnvelope[] | undefined): string[] {
  const byId = new Map<string, string>()
  for (const { event: e } of events ?? []) if (e.type === 'user.message') byId.set(e.id, e.text)
  const out: string[] = []
  for (const text of byId.values()) if (out.at(-1) !== text) out.push(text)
  return out
}
