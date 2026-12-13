---
status: active
decided-by: user
summary: A session idle for a while with no background tasks has its process ended, and the next message wakes it; the conversation is always read from Sennit's own log.
terms: Sleep, Wake, Asleep, Event log, Claude session id, Live task
---

# Idle sessions sleep and wake on the next message

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Sessions, "Lifetime and resume") and the spike findings (`spikes/stream-json/FINDINGS.md`, #12). The code is `SessionManager.tick` in `server/sessions/manager.ts`; the default is 30 minutes (`server/store/settings.ts`).

Decision: every live session is one Claude process. A session idle with nothing pending (no queued message, no open decision, no live task) for the sleep setting has its process ended. Sending to an asleep session starts a new process that resumes by Claude session id, in about 10 seconds. Because Claude replays no history on resume, the conversation view always reads Sennit's own event log.

Why: keeping every process alive costs memory per session, and ending them costs a wait on the first message after sleep. Ending was preferred, with the wait shown as "waking up". Live tasks, ambient ones included, keep a session awake so that sleeping never kills background work silently.
