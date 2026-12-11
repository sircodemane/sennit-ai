---
title: Finalize a feature: push to the remote, open a PR, wait for CI and merge, each behind its own gate
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/17
found: 2026-12-11, raised by the user while moving Sennit's own development to GitHub issues and PRs
---

## Now

A feature ends with its approved work on `sennit/<slug>` in the person's checkout, pushed there behind the `pushBack` gate (`2026-12-08-clone-per-feature-design.md`, "Pushing back"). Landing is the person's job: pushing to a real remote, opening a PR and merging all happen outside Sennit. The overview plans this as part 3, "Finalize: PR or merge", with one `ask / auto / off` gate (`2026-12-06-sennit-overview.md:140,153`), and the clone design names "a later, gated push to remote" as future work (`2026-12-08-clone-per-feature-design.md:20`). The connected-workstreams design kept landing out of scope (`2026-12-10-connected-workstreams-design.md:34`).

## Want

Sennit can take a feature all the way to landed, and the same workflow suits people with very different levels of control (the user, 2026-12-11). The user is loose with gates when building Sennit, for a quick cycle, and strict at work. If one workflow suits both without much pain, that is a real test of how flexible Sennit is for people with different permission models.

Proposed by Claude: Finalize as a chain of steps, each its own gate (auto / ask / off, per person, per-project override, like the other workflow gates), rather than one switch:

```
approved branch ─▶ push to remote ─▶ open PR ─▶ wait for CI ─▶ merge
                   [gate]            [gate]                    [gate]
Sennit dev:        auto              auto                      auto (on green)
Work:              ask               ask / off                 off (humans merge)
```

- Sennit runs each step, never an agent. The clone already can't push (clone design, decision 3), so the gates stay enforced by Sennit's code, not a prompt.
- Push to remote runs from the person's checkout (`git push origin sennit/<slug>`), as the clone design foresaw, without touching their working files. Never `--force`.
- Merge `auto` means "merge once required checks pass", not "merge now".

## Why

Built generically, for any repo and host, not shaped around how Sennit itself is built. Running Sennit's own PRs by hand first (issues and PRs on GitHub, merged when CI is green) should show what Finalize has to handle before it is designed.

## Notes

Open questions for the design round:

- Hosts: GitHub first (through `gh` or the REST API)? GitLab, Bitbucket, or none (merge locally into a base branch, the overview's "merge back to the feature branch" option)?
- Auth: whose credentials, and how Sennit finds out it has none (no `gh`, not logged in), and says so plainly.
- CI: how Sennit waits for checks, what it shows while waiting, and what a red or flaky run does (stop and tell the person? hand the failure to a fixer session?).
- Review comments on the PR: ignored, shown in Sennit, or fed back into a fix loop (overlaps part 3's fix loop).
- Merge method (merge commit, squash, rebase): the repo's setting, a Sennit setting, or asked.
- Conflicts with the base branch at merge time, and how this meets stacked same-repo features from connected workstreams (merge order follows the landing notes?).
- Landing notes (`2026-12-10-connected-workstreams-design.md`, "Landing notes") as the PR body, or part of it.
- Start a feature from an issue, and close the issue from the PR (`Fixes #N`), so the loop runs issue → feature → PR → closed issue.
- Teams that forbid agents pushing anywhere: with every gate off, Finalize must end exactly where features end today.
