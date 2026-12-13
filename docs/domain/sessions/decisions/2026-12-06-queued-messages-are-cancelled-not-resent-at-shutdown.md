---
status: active
decided-by: agent
summary: A message still waiting to be sent when a session ends is logged as cancelled, never sent after a restart.
terms: Queued message, Interrupted when Sennit stopped, Event log
---

# Queued messages are cancelled, not resent, at shutdown

Context: inferred from the code, not stated in a spec: `stopForShutdown` and `cancelUnstarted` in `server/sessions/manager.ts` (added in the commit "visible loss of queued messages at shutdown", 2026-12-06), whose comment gives the reason.

Decision: messages Sennit still holds at shutdown, and messages Claude had but never started when it exits, are logged as cancelled. The conversation shows them as not sent, and the session is marked interrupted. They are not sent again after a restart.

Why: sending a message hours later could surprise the person, because it would run in a situation they have left. Re-sending would keep their work, and was passed over because a visible loss is safer than an unwanted action. Recorded as an agent record because no spec states it.
