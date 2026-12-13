---
status: active
decided-by: user
summary: A task can depend on a task in another feature and waits until that task is approved; skipped does not count, the feature waits in place instead of running later tasks, and run order counts when checking for deadlock.
terms: Cross-feature dependency, Blocked, Task status, Runner, Needs you (task)
---

# A task waits on an approved task in another feature

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § Goals and § Design, "Cross-feature dependencies"). The rules below are marked "my call" in the spec, some "after the builder check": the spec author's choices, approved with the spec. The code is `server/workflow/deps.ts` and `shared/workflow.ts`.

Decision: a task's dependencies may name a task in another feature, in the same project or another. A dependency is met only when the upstream task is approved; a skipped task does not meet it, and the dependent task goes to needs you as a lost dependency (with the option to run without it). A met dependency stays met if the upstream feature later goes on or gets more tasks; a change to already approved work reaches the dependent as a message. A dependent task whose dependency is unmet is blocked and the feature waits there; it does not skip ahead to later tasks. Because tasks run one at a time, each in effect waits on the one before it, so a deadlock check counts run order and refuses a cycle that exists only through it. A feature still in requirements or planning cannot be depended on.

Why, as the spec gives it: a skipped task's work may not exist; running out of order is the job of the lanes the spec leaves for later; and the person gets the speed they want by pressing Start while dependencies are unmet, since the tasks before the first blocked one run at once. The deadlock check follows from tasks running in order; the spec states it as the rule.
