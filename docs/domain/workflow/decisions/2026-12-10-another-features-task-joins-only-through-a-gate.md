---
status: active
decided-by: user
summary: A task requested from another feature joins its plan only through the Task requests gate, which asks by default, and the requesting task waits for it.
terms: Task request, Cross-feature dependency, Feature, Assessor, Parked task
---

# Another feature's task joins only through a gate

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § Anti-goals ("One feature quietly rewriting another's plan") and § Design, "Requesting a task from another feature"). Where the accepted task goes in the target's order, and that a done feature reopens, are marked "my call": the spec author's choices, approved with the spec. The code is `server/workflow/machine.ts` and the request handling in `server/workflow/runner.ts`.

Decision: an implementer, fixer or assessor that finds it needs something another feature never planned asks for a task; it never adds one. The requesting task depends on the proposed task and waits (its implementer commits what it has and finishes for now, which parks the task). The target feature receives the request, an assessor sizes it as small and in scope or as changing the plan, and the Task requests gate (see the gates glossary) decides: ask by default; auto accepts only what was sized small and in scope. An accepted task is added after the target's last task, or earlier if that position would deadlock; a done feature reopens, and a paused one stays paused. A declined request sends the requesting task to needs you with the person's note.

Why, as the spec gives it: one feature must not quietly rewrite another's plan, and every automatic step is a gate the person sets. Not a stated reason: asking by default means a request from an unattended run can wait for the person.
