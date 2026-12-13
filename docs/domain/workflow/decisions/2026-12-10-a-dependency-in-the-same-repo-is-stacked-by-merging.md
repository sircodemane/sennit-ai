---
status: active
decided-by: user
summary: When the upstream feature is in the same repo, Sennit merges its approved commit into the dependent's clone between sessions, with a plain merge and never a rebase or a force.
terms: Linked work, Cross-feature dependency, Clone, Landing note, Needs you (task)
---

# A dependency in the same repo is stacked by merging

Context: the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § Design, "Wiring upstream work into a clone", the bullet "Same repo: stack it, like stacked PRs"). The user decided it on 2026-12-10, after the builder check. The review-diff detail is marked "my call". The code is `server/workflow/git.ts`.

Decision: when a task's dependency on another feature in the same repo is met, Sennit fetches the upstream feature's approved commit into the dependent's clone and merges it into the dependent's branch before the task's session starts, so the task builds and tests against real code. The merge is Sennit's step, never an agent's, and it never rewrites history. If it conflicts, Sennit aborts it, leaving the clone as it was, and the task goes to needs you with the files named; the person can resolve it by hand and retry, or remove the dependency. The dependent's landing notes then say it contains the upstream branch and must land after it. The task's change for review starts after the merge, so reviewers see only the task's own work.

Why: the user chose it "like stacked PRs", and the spec states no further reasons. The spec separates this deliberate build-on from the conflict warnings between unrelated features, which merge nothing. A consequence, not a stated reason: the dependent branch carries the upstream's commits and cannot land before it.
