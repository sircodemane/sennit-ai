---
status: active
decided-by: user
summary: Features talk through messages Sennit keeps and routes from facts it holds, delivered at a feature's next session; agents neither choose recipients nor read Sennit's database.
terms: Message, Feature, Assessor, Overlap, Cross-feature dependency
---

# Sennit routes messages; agents do not

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § Approaches, "A (chosen)", and § Design, "The message stream"). The user chose approach A on 2026-12-10. The routing details and the cost limits are marked "my call": the spec author's choices, approved with the spec. The code is `server/workflow/messages.ts` and `server/workflow/messageStore.ts`.

Decision: Sennit is the post office. Messages are kept in its own store; agents add some through tools (an announcement, a task request) and Sennit adds its own from facts it sees (a task approved, a plan edited, files overlapping). Sennit routes each message from dependencies and overlapping files: agents never pick recipients. A message reaches a feature in the first message of its next session; before a feature runs it waits for planning or the run; a short assessor session handles those that need a decision sooner. Delivery to a live session is a queued message at the end of its turn, never an interruption.

Why, as the spec gives it: it fits what exists (tools validated on arrival, status written only by Sennit, every automatic step gated, fresh sessions per role). Rejected: a shared inbox that every agent is told to check (depends on agents remembering to look, a prompt-only rule, and a waiting or finished feature has no session to check) and agents querying the database directly (they would depend on internal tables, see more than their role needs, and Sennit could not tell what anyone read). The spec names the cost: tokens per assessment, which is why messages are batched.
