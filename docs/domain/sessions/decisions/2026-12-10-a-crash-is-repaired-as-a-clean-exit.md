---
status: active
decided-by: agent
summary: When a session's log ends without an exit, Sennit writes what a clean exit would have, so a crash looks like an interrupted quit.
terms: Crash repair, Interrupted when Sennit stopped, Withdrawn decision, Queued message
---

# A crash is repaired as if it had exited cleanly

Context: inferred from the code, not stated in a spec: `repairCrash` in `server/sessions/crash-repair.ts` (added 2026-12-10), applied to the session logs when the manager loads them.

Decision: if a session's log last shows a Claude process ready and never exited, Sennit appends what a clean exit would have: the decisions that process left open are withdrawn, the messages still waiting are cancelled, an exit is logged with the reason "Sennit closed before Claude exited", and the session is marked interrupted when it was mid-turn.

Why: without it a crash leaves decisions that can never be answered and messages shown as queued forever. Repairing was preferred to leaving the log as found, and makes a crash and a quit end the same way, so a reader needs only one set of rules. Recorded as an agent record because no spec states it.
