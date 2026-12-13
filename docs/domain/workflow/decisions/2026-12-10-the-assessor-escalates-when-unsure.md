---
status: active
decided-by: user
summary: A read-only assessor absorbs low-cost changes as recorded calls and escalates anything that changes what gets built or that it is unsure about; assessments are batched and chains of them never loop.
terms: Assessor, Call made, Message, Overlap, Feature
---

# The assessor escalates when unsure

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § The assessor, "The sorting rule" and "Cost limits"). The sorting rule is "the user's". The cost limits are marked "my calls": the spec author's choices, approved with the spec. The brief is `server/workflow/prompts/assessor.md`; the batching is `server/workflow/batcher.ts` and `server/workflow/runner.ts`.

Decision: when a message needs a decision before the feature's next session, Sennit starts an assessor: a read-only session, like the planner and reviewer, that sorts and does not code. It absorbs a message when the change is low cost and does not change what gets built, recording each as a call made, and escalates to the person when it changes what gets built, conflicts with the spec, or the assessor is unsure. Messages are batched after a short quiet period; at most one assessor runs per feature at a time; an assessor's own task edits may start assessors on dependent features, and a chain is allowed but a message caused by the same feature's own change in that chain never starts another. A failed assessor puts a needs-you on the feature while its own run carries on.

Why, as the spec gives it: the sorting rule is the same reasoning a planner uses for "calls I made on my own" against "things you should look at", and the brief says to escalate when unsure. The limits exist to stop token spend running away: an assessment per message, re-assessing the same thing, and assessors starting each other in a loop. The part of the sorting that the person's Absorb changes gate controls is in the gates glossary.
