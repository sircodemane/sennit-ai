---
status: active
decided-by: user
summary: Sennit keeps the artifacts it produces (specs, plans, tickets, reviews) in a local store outside the user's repo by default.
terms: Artifact, Local store, Project
---

# Artifacts stay out of users' repos by default

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Where it comes from and § Users and constraints) records that the director tool this grew from committed specs, plans and charters to the main branch, and that Sennit will be used by colleagues whose repos have rules about AI-generated files.

Decision: Sennit writes non-code artifacts (specs, plans, tickets, test checklists, reviews, research, decisions) to a local store outside the project's repository and does not commit them. This is a default, not a ban: it may later become a per-project setting.

Why: there is real tension around AI-generated artifacts in repositories, and until that is settled the safest choice is to keep them out. Committing them by default would be hard to take back once colleagues' repos hold them, and a reader would not expect a tool that edits code to leave its own files out of the repo. The alternative, committing artifacts as the earlier tool did, was rejected for that reason.
