# Sennit development on GitHub issues and PRs

Short design (a small change), approved by the user on 2026-12-11.

## Intent

The user is bringing colleagues into Sennit's development. Today a colleague messages the user, who relays it to Claude, who writes a ticket in `docs/tickets/`. Colleagues should file work themselves, and the user wants GitHub issue forms so a well-formed ticket doesn't depend on remembering every section and field (the user, 2026-12-11).

This is how we build Sennit, not a Sennit feature. The product side, a gated Finalize step (push, PR, CI, merge), is a separate later project: `docs/tickets/2026-12-11-finalize-push-pr-merge.md`.

## Goals

- Anyone can file a bug, an enhancement (feature or quality-of-life change) or a QA item (a manual test still to run) through a form on GitHub, without `gh` or any other tool.
- GitHub issues are the one list of open work.
- Work lands on `main` only through a PR whose CI passes on Linux, macOS and Windows.
- Claude merges its own PRs once CI is green (the user's choice for Sennit development). PRs from colleagues wait for the user's review.

## Non-goals and anti-goals

- No Sennit product code changes.
- Not two lists kept in sync. Issues replace tickets; they don't mirror them.
- No branch-protection rule Claude can bypass: it applies to admins, since Claude pushes as the user.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Issues replace tickets | One list colleagues see; agents need `gh` and network to read a brief, and the history leaves git |
| B | Issues as an inbox, ticket files stay the record | Agents keep working from files; every item lives twice and drifts, and someone still relays |

Merging: the user picked "Claude merges once CI is green" over "the user merges every PR" (a bottleneck with parallel workstreams) and "decided per PR".

## Design

**Issue forms** in `.github/ISSUE_TEMPLATE/`: Bug, Enhancement, QA, each a `.yml` form adding its own label (`bug`, `enhancement` (GitHub's default label, covering features and quality-of-life changes), `qa`) plus `triage` (not looked at yet; Claude removes it when it adds the investigation). Labels revised by the user during build, 2026-12-11: `qol` and `feature` folded into `enhancement`, `check` renamed `qa`, `triage` added. Fields: title, **What happens** (bug) or **Now** (others), required; **Want**, required; **Evidence**, optional. **Why** (the cause with `file:line`) and **Test first** are not on the forms: Claude adds them as a comment when it picks the issue up. `config.yml` turns off blank issues.

**Status**: open/closed replaces `open`/`done`/`dropped`. An `in progress` label (the user's choice) replaces `doing`. A dropped issue is closed as "not planned" with the reason in a comment.

**Migration**: each open ticket (19, plus the Finalize ticket) becomes an issue with the right type label. The body is the ticket's text, with a link to the file. The file stays and gets `status: moved` and `issue: <url>` in its header, so the many references to ticket file names still resolve. `docs/tickets/` becomes a read-only archive. Its README points to Issues. `npm run tickets` and `scripts/tickets.ts` (and its tests) are removed.

**Landing**: branch protection on `main` requires a PR and the three CI jobs (`test` on ubuntu, macos, windows), enforced for admins. The repo allows auto-merge and merge commits. A branch lands with `git push`, `gh pr create`, `gh pr merge --auto --merge`. A PR that fixes an issue says `Fixes #N` so the merge closes it. Merge commits, not squash (Claude's call): they keep each task's test-first commits, as `main` has today.

**Docs**: a short `CONTRIBUTING.md` for colleagues: filing an issue, the labels, and how a PR lands. Claude's memory note about tickets is updated.

**Prerequisite (the user)**: install `gh` (`winget install --id GitHub.cli`) and run `gh auth login`.

## Left to the builder

- Exact form wording, descriptions and placeholders.
- The exact required-check names, read from a real CI run.
- Label colours and descriptions.
- How the migration script is run (a one-off, not kept in the repo).
