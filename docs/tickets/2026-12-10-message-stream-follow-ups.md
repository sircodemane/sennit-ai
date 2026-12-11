---
title: Small follow-ups from the message stream and task request reviews
type: qol
status: done
found: 2026-12-10, task and final reviews of the connected-messages branch (plan docs/superpowers/plans/2026-12-10-connected-plan2-messages.md)
closed: 2026-12-11, 2db0328 (batch E merges; the items kept or dropped are under Notes)
---

## What happens

The reviews of plan 2 of connected workstreams (spec `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`) left these items. None loses work. Several fit plan 3 (the UI).

Behaviour:

- **A failed assessor can only be retried, never dismissed.** If it keeps failing (the project folder is gone), the feature shows needs you for good. Add a Dismiss that releases its messages.
- **An accepted request's ref is not re-answered after a re-plan.** A feature started from a request links the requester to its last task at the first plan save. Accepted requests link to the added task. A later re-plan that drops that task asks first (plan 1), then sends the requester to `dependency_lost`. That works, but nothing offers to re-link. No cycle check is made on the new-feature link either.
- **`onRequestAccepted` doesn't check `state === 'pending'`**, so a late accept clears a request that was already declined.
- **Two declined-and-accepted requests on one task**: when one is declined and another later accepted, the task resumes without asking. Only the new implementer's first message names the decline.
- **`report_assessment` accepts two `requests` entries for one message.** The brief says "exactly one".
- **Auto-accept only covers asks sized in the current report.** An ask sized small earlier, then refused, is not retried.
- **A removed requester's `task_request` message stays in the target's inbound** and the next session's "From other features". The card itself is withdrawn.
- **Released messages after a restart wait for the next message** when the feature has nothing to Resume (allowed by the plan's constraint, but may surprise).
- **A failed `remoteUrl` read is cached until restart**, so two clones of one remote may be treated as different repos after a transient failure.
- **`answerFromRequest` posts before saving `fromRequest` cleared**: a failing save would give the planner a misleading error reply.
- **A parked fixer resumes as an implementer.**
- **The retry order on a preparing feature**: Retry restarts a failed assessor before a preparing feature's own blocked retry.
- **No caps on `areas`/`dependsOn` list lengths** in `proposedTask` and task patches.
- **The redundant phase condition** in `afterChange`'s `plan_changed` check.

Tests missing:

- the order between a blocked feature and a failed assessor in `featureAttention`;
- a reviewer getting `deliveredTo`, a `plan_changed` with `specVersion`, a git failure sending `files: []`, a replaced session start not marking messages delivered;
- messages arriving while an assessor runs getting a second batch; a failed assessor surviving a restart;
- e2e: `reader.next` scans from the start of the buffer, scenario `mcp` steps don't check the reply, and there is no run with both features' tasks going at once.

## Want

Each item fixed or consciously dropped.

## Notes

Fixed in batch E (2026-12-11):
- A failed assessor can be dismissed. Its messages go back in the queue and ride along with the next assessment.
- Accepting into a new feature is refused when it would make a cycle.
- A late accept leaves a declined request alone.
- `report_assessment` refuses sizing a message twice.
- A removed requester's `task_request` messages are retired.
- A failed `remoteUrl` read is tried again.
- `answerFromRequest` saves before it answers.
- A parked fixer resumes as a fixer: `parked` is `'implementer' | 'fixer'`, and a stored `true` reads as implementer.
- Retry follows the `featureAttention` order.
- `areas`/`dependsOn` are capped at 50 entries of 500 characters.
- The redundant phase check is gone.
- The e2e reader keeps a cursor, and fake Claude fails a scenario whose `mcp` step gets an error reply (unless `allowError`).
- The missing runner tests were written.

Dropped:
- Re-linking after a re-plan drops the requested task: `dependency_lost` already offers Remove dependency.
- One request declined and another accepted resumes without asking: the task got one of its asks, and the implementer is told about the decline.
- Auto-accepting asks sized in an earlier report: a refused auto-accept leaves the card for the person, which is the intended fallback.
- Messages released at a restart wait for new mail: this follows "no agent work on its own after a restart".
- An e2e run with both features' tasks going at once: expensive and timing-sensitive; runner tests cover running in parallel.

Left over: a resumed fixer's first message has no "Picking up" section (see 2026-12-11-resumed-fixer-picking-up.md).
