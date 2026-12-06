import { useSennit } from '../store.ts'

/** Placeholder: Task 17 replaces this with the conversation view. */
export function Conversation() {
  const session = useSennit((s) => (s.selectedSessionId ? s.sessions[s.selectedSessionId] : undefined))
  return (
    <main className="chat" aria-label="Conversation">
      {session ? <div className="chat-header">{session.title}</div> : <p className="muted">Select a stream to see its conversation.</p>}
    </main>
  )
}
