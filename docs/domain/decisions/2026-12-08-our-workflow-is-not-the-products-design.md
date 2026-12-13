---
status: active
decided-by: user
summary: How we develop Sennit differs from how Sennit works for its users, and no product behaviour is assumed from our own workflow.
terms: Artifact
---

# Our development workflow is not the product's design

Context: the user, stated on 2026-12-08. The people building Sennit commit their specs and docs, track their work as tickets and use a spec-and-plan routine, while the product keeps artifacts out of users' repos and serves colleagues with other habits.

Decision: never assume a Sennit behaviour because it is how we work on Sennit. A lesson from our own workflow may inform the product only after it has been made generic, so that it holds for users who work differently.

Why: copying our habits into the product would quietly impose them on every user, and it would be costly to unwind once built in. Without the rule a reader would reasonably take our workflow as a model of the product. The alternative, designing the product around its builders' routine, was rejected for those reasons.
