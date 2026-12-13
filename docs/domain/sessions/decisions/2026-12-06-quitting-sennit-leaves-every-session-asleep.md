---
status: active
decided-by: user
summary: When Sennit shuts down every Claude process is stopped, mid-turn sessions are marked interrupted and their open decisions withdrawn, and the next start finds every session asleep.
terms: Interrupted when Sennit stopped, Asleep, Withdrawn decision, Session
---

# Quitting Sennit leaves every session asleep

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Sessions, "Lifetime and resume"). The code is `stopForShutdown` in `server/sessions/manager.ts`.

Decision: on shutdown Sennit stops every Claude process. A session that was mid-turn is marked "interrupted when Sennit stopped" and any decision it had open is closed as withdrawn. On the next start every session is asleep, whatever it was doing. If the person quits with turns running, Sennit asks first.

Why: a process that outlives Sennit would run unseen, with decisions nobody can answer. Keeping sessions alive across a restart is not possible, and the alternative of resuming a mid-turn session automatically would act on the person's behalf unasked, so the person sees the interruption and sends the next message themselves.
