---
status: active
decided-by: user
summary: Across repos, upstream work is a read-only snapshot that the agent links through files git does not track, and Sennit checks every finished task's commits for local paths into its own folders.
terms: Linked work, Snapshot, Cross-feature dependency, Landing note, Needs you (task)
---

# Links to other features live only in untracked files

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § Design, "Wiring upstream work into a clone", and § Anti-goals). The spec marks the snapshot rules, the untracked-only rule and the agent doing the linking as "my call, after the builder check": the spec author's choices, approved with the spec. The code is `server/workflow/git.ts` and the link check in `server/workflow/runner.ts`.

Decision: when the upstream feature is in a different repo, Sennit makes a read-only snapshot of its approved work and shares it between every dependent that needs that commit. The snapshot only moves between sessions, never under a running one. Linking it into the build is the agent's job and is ecosystem-specific; the agent may link only through files git does not track, registers each with Sennit, and Sennit keeps them out of git status for that clone. A tracked file edited only to link is an escalation to the person, not a workaround. When a task finishes, Sennit searches its commits for any path into Sennit's own folders; a hit gets one follow-up in the same session and then goes to needs you. A submodule pointer to a commit that exists only locally is allowed as final work and recorded as a landing note.

Why, as the spec gives it: a task cannot finish with a dirty tree, so a link in a tracked file would trip that on every task; every common ecosystem supports an untracked way to link; Sennit does not try to link generically; and a local link reaching the person's checkout unannounced is an anti-goal, so the check is code, not a prompt rule.
