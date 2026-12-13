---
status: active
decided-by: user
summary: Three agent review rounds without a clean result stop and ask the person, and only important issues send a task to a fixer.
terms: Agent review, Pass and round, Fixer, Needs you (task)
---

# Agent review stops after three rounds, and only important issues count

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § The task runner, bullets "Agent reviewer", "Request changes, and rounds" and "Review severity"). The spec marks all three as "my call": the spec author's choices, approved with the spec. The limit is `REVIEW_ROUND_LIMIT` in `server/workflow/machine.ts`.

Decision: after three agent review rounds without a clean review, the task goes to needs you instead of running another round. The count is per pass through review, so it starts again after the person requests changes. A reviewer marks each issue important or minor; only important issues send the task to a fixer, and minor ones are recorded and shown to the person but count as clean.

Why, as the spec gives it: the limit stops endless token spend, and ignoring minor issues keeps nitpicks from using up rounds. Not a stated reason: three itself is a chosen number, not derived.
