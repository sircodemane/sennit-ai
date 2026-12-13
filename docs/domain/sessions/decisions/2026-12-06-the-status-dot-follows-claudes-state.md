---
status: active
decided-by: user
summary: A session's status dot follows Claude's own state events and the inbox, never whether Sennit just sent something.
terms: Status dot, Session, Working, Needs you, Done (unread)
---

# The status dot follows Claude's own state

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Sessions, "States (the status dot)") says a session can start a turn with no message from Sennit, for example when background work finishes. The code is `deriveState` in `server/sessions/state.ts`.

Decision: a session's dot is derived from what Claude reports (running, needs action, idle), from whether a decision of the session is open, and from whether a turn finished unread. It is never derived from Sennit having sent a message.

Why: tracking sends would show a session as idle while a finished background task has started a turn on its own, and as working after a send that Claude has not started. Following Claude costs a dependency on its state events, and was preferred because the dot is the only signal that a turn finished.
