---
status: active
decided-by: user
summary: Each feature works in its own full git clone made from the person's project folder, not in a git worktree.
terms: Clone, Feature, Setup command
---

# A feature works in its own clone

Context: the clone-per-feature spec (`docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`, § Intent and § Approaches). It supersedes the "Branch and worktree" section of the part 2 spec. The code is `server/workflow/git.ts`.

Decision: when a run starts, Sennit makes a full local clone of the project's git root for the feature, on a branch of its own, and every session of the feature works there. The person's checkout is never changed except by Sennit pushing that branch into it. The clone is made directly from the project folder, not through a Sennit-kept bare repo.

Why, as the user gave it on 2026-12-08: advice from a more experienced colleague who built a similar tool, that worktrees feel clunky and immature, and that clones match how a developer works (clone, branch, push). A clone is an ordinary repo, so nothing worktree-specific can go wrong: no branch locked by another worktree, no shared lock files or hooks, no tools confused by a file standing in for the git folder. Rejected: a Sennit-held bare repo per project (a second hop and a second repo for no gain yet) and a shared-object clone (git warns that cleaning up the source can corrupt it). Trade-off the spec accepts: across drives each clone is a full copy of the repository, and feature sessions no longer share Claude Code's memory and approvals the way worktrees of one repo do.
