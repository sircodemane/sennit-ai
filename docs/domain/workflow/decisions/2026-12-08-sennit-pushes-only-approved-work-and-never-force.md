---
status: active
decided-by: user
summary: Only Sennit pushes, only approved work goes to the person's checkout, never by force and never to a remote; agents only commit, and a clone's plain push is made to fail.
terms: Clone, Push target, Task, Feature
---

# Sennit pushes only approved work, and never by force

Context: the clone-per-feature spec (`docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`, § Anti-goals, § Non-goals and § Design, "Pushing back"). The user decided on 2026-12-08 that the branch goes back into the person's own checkout, not to a real remote and not to a Sennit-held hub. The spec marks the unusable push address and the approved-only push target as "my call": the spec author's choices, approved with the spec. The code is `server/workflow/git.ts` and the push step in `server/workflow/runner.ts`.

Decision: agents commit and never push. Sennit pushes the feature's branch from the clone into the person's checkout, by path, and never forces it: a push git refuses stays refused and the person is told, while the run carries on. What is pushed is the push target, never the branch tip, because Sennit starts the next implementer as soon as a task is approved and the tip may already hold unreviewed commits. The clone's own push address is set to something that fails, so an agent's plain push errors; the spec calls it a guard against accidents, not a security boundary. Pushing to GitHub or any real remote is left to the person.

Why, as the spec gives it: the team is wary of agents pushing; a push must never overwrite anything in the person's checkout; and the person must be able to watch approved work arrive and push it on with their own tools. Whether the push happens at all is the Push back gate (see the gates glossary).
