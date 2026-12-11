# GitHub Issues and PRs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sennit's own work is filed through GitHub issue forms, tracked as issues, and lands on `main` only through PRs that pass CI.

**Architecture:** Repo files (issue forms, `CONTRIBUTING.md`, archive README) plus GitHub-side state (labels, issues, branch protection, repo settings) made with `gh`. All file changes go on one branch, `chore/github-issues-and-prs`, which is itself the first PR to land under the new rules.

**Tech Stack:** GitHub issue forms (YAML), `gh` CLI, Node 24 for the one-off migration script.

**Spec:** `docs/superpowers/specs/2026-12-11-github-issues-and-prs-design.md`

## Global Constraints

- Repo: `sircodemane/sennit-ai`. Default branch `main`.
- Type labels: `bug`, `enhancement`, `qa`. Status labels: `triage` (added by every form), `in progress` (not `doing`). Ticket type mapping: bug→bug, qol/feature→enhancement, check→qa. Migrated tickets get no `triage` (already investigated).
- Form fields: title; **What happens** (Bug) or **Now** (the others), required; **Want**, required; **Evidence**, optional. No Why, no Test first.
- Blank issues off.
- Migrated ticket files keep their name and body; header gets `status: moved` and `issue: <url>`.
- Branch protection on `main`: PR required, the three CI `test` jobs required, enforced for admins. Auto-merge allowed; merge commits allowed (squash and rebase may stay on, but we land with `--merge`).
- The migration script is one-off: not committed.
- Plain, short wording in forms and docs (the project's writing style: see existing tickets and specs).

## Review Focus

1. **Running the migration twice** must not make duplicate issues: a ticket whose header already has `issue:` is skipped. (Task 3, step 2.)
2. **Labels that already exist** (GitHub's default `bug`) must not fail the setup: create with `--force`. (Task 1, step 1.)
3. **Ticket files with a BOM or CRLF line endings** (PowerShell 5.1 writes BOMs) must still have their header found and rewritten, and the issue body must not start with the front matter. (Task 3, step 2.)
4. **Required check names that don't exactly match the CI job names** leave every PR waiting forever. Read them from a real run on this branch's PR before setting protection. (Task 4, step 2.)
5. **An invalid form YAML** doesn't fail anything locally; GitHub just shows an error on the New issue page. Check the page in a browser. (Task 4, step 5.)

---

### Task 0: Prerequisite check (the user installs `gh`)

- [ ] **Step 1:** Run `gh auth status`. Expected: logged in to github.com as `sircodemane` with `repo` scope. If `gh` is missing or logged out, stop and ask the user to run `winget install --id GitHub.cli` and `gh auth login`.
- [ ] **Step 2:** `git switch -c chore/github-issues-and-prs` from an up-to-date `main`.

### Task 1: Labels and issue forms

**Files:**
- Create: `.github/ISSUE_TEMPLATE/bug.yml`, `enhancement.yml`, `qa.yml`, `config.yml`

- [ ] **Step 1: Labels.** `gh label create <name> --force --color <hex> --description <text>` for `bug` (keep), `enhancement` ("New feature or quality-of-life change"), `qa` ("A manual test still to run"), `triage` ("Not looked at yet"), `in progress` ("Someone is working on this"). Verify: `gh label list` shows all five.
- [ ] **Step 2: Forms.** Each form: `name`, `description`, `labels: [<type>, triage]`, `body` with a `textarea` per field (ids `now` or `what_happens`, `want`, `evidence`), `validations.required: true` on the first two. Bug's first field is labelled "What happens" ("What you see, step by step"); the others "Now" ("How things are today"). QA's "Want" says what the test should show. Leave `title` to the issue's own title field (optional `title:` prefix is the builder's call).
- [ ] **Step 3: `config.yml`** with `blank_issues_enabled: false`.
- [ ] **Step 4: Verify the YAML parses:** `npx --yes yaml@2 valid < <file>` for each of the four. Expected: no error. (GitHub's own form check happens in Task 4, step 5.)
- [ ] **Step 5: Commit** `feat(github): issue forms for bugs, quality-of-life changes, features and checks`.

### Task 2: Retire the ticket script, archive the folder, add CONTRIBUTING

**Files:**
- Delete: `scripts/tickets.ts`, `scripts/tickets.test.ts`, `docs/tickets/_template.md`
- Modify: `package.json` (remove the `tickets` script), `docs/tickets/README.md`
- Create: `CONTRIBUTING.md`

- [ ] **Step 1:** Delete the files and the `tickets` npm script. Check whether `tsconfig.json` still needs `"scripts"` in `include` (`copy-prompts.ts` lives there, so it likely stays).
- [ ] **Step 2: Rewrite `docs/tickets/README.md`:** this folder is the archive of Sennit's work tickets up to 2026-12-11. New work is filed as GitHub issues (link to the repo's Issues). A ticket with `status: moved` continues in the issue its `issue:` line names. Files are kept so existing references to them still resolve. Don't add new tickets here.
- [ ] **Step 3: Write `CONTRIBUTING.md`**, short, for colleagues: file work through New issue and pick a form; what the three types mean, and `triage`; `in progress` label; work decided against is closed as "not planned" with the reason in a comment; Claude adds the investigation (cause, test) as a comment when it picks an issue up; how work lands (branch, PR saying `Fixes #N`, CI on Linux, macOS and Windows must pass, then it merges; PRs from people other than the maintainer wait for review); `npm ci`, `npm run typecheck`, `npm test` to check locally.
- [ ] **Step 4: Verify:** `npm run typecheck` and `npm test` pass (from `D:/projects/sennit`, upper-case drive). `git grep -n "npm run tickets" -- ':!docs/superpowers' ':!docs/tickets'` prints nothing.
- [ ] **Step 5: Commit** `chore: retire docs/tickets for GitHub issues; add CONTRIBUTING`.

### Task 3: Migrate open tickets to issues

**Files:**
- One-off script outside the repo (for example in the session's scratch dir): `migrate-tickets.mjs`
- Modify: every `docs/tickets/*.md` with `status: open` or `status: doing` (20 files, including `2026-12-11-finalize-push-pr-merge.md`)

**Interfaces:**
- Consumes: labels from Task 1.

- [ ] **Step 1: Count first.** List files whose header status is `open` or `doing`; expect 20. Write the list down for step 4.
- [ ] **Step 2: Write the script.** For each `docs/tickets/*.md`: strip a leading BOM, normalise CRLF for parsing, read the front matter. Skip unless status is `open` or `doing`, and skip if the header already has `issue:`. Body = the text after the closing `---`, trimmed, then a footer line: `Moved from [docs/tickets/<file>](https://github.com/sircodemane/sennit-ai/blob/main/docs/tickets/<file>) on 2026-12-11.` Create the issue with `gh issue create --repo sircodemane/sennit-ai --title <title> --label <type> [--label "in progress" if doing] --body-file <tmp>` (via `execFileSync`, args as an array, never a shell string). Take the URL from stdout. Rewrite the header in place: `status: moved`, add `issue: <url>` after it, keep every other line, and keep the file's original line endings and BOM. Run issues in file-name order (oldest first), so issue numbers follow ticket dates.
- [ ] **Step 3: Dry run** with a `--dry-run` flag that prints title, labels and the first lines of the body per ticket and changes nothing. Check: 20 entries, no body starts with `---` or `title:`.
- [ ] **Step 4: Run it for real.** Verify: `gh issue list --state open --limit 100` shows 20 issues with the right labels; `git grep -l "status: open" docs/tickets` and `git grep -l "status: doing" docs/tickets` print nothing; every changed file has an `issue:` line. Run the script a second time: it creates nothing.
- [ ] **Step 5: Commit** `docs(tickets): open tickets moved to GitHub issues`.

### Task 4: Protect `main` and land this branch through its own PR

- [ ] **Step 1: Repo settings.** `gh repo edit sircodemane/sennit-ai --enable-auto-merge --enable-merge-commit`. Verify with `gh repo view --json autoMergeAllowed,mergeCommitAllowed`.
- [ ] **Step 2: Open the PR.** `git push -u origin chore/github-issues-and-prs`; `gh pr create --base main` with a body summarising the change and linking the spec. Wait for CI (`gh pr checks --watch`). Record the three check names exactly as shown (expected `test (ubuntu-latest, 24.x)`, `test (macos-latest, 24.x)`, `test (windows-latest, 24.x)`). If CI fails, fix on the branch first.
- [ ] **Step 3: Branch protection.** `gh api -X PUT repos/sircodemane/sennit-ai/branches/main/protection` with JSON (`--input`): `required_status_checks: { strict: false, contexts: [<the three names>] }`, `enforce_admins: true`, `required_pull_request_reviews: null`, `restrictions: null`. No required approving review: the maintainer can't approve their own PR. Verify: `gh api repos/sircodemane/sennit-ai/branches/main/protection` shows the three contexts and `enforce_admins.enabled: true`.
- [ ] **Step 4: Land it.** `gh pr merge --auto --merge`. Verify: the PR shows merged after checks pass, `git switch main && git pull` brings in the merge commit.
- [ ] **Step 5: Browser check.** Open `https://github.com/sircodemane/sennit-ai/issues/new/choose` in headless Edge (screenshot): three forms listed, no blank-issue option, and opening one form shows the fields with no YAML error banner.

### Task 5: Update Claude's memory

- [ ] **Step 1:** In `C:\Users\Cody\.claude\projects\d--projects-sennit\memory\`, rewrite `project-tickets-in-docs.md` (and its `MEMORY.md` line) to say: Sennit's work is tracked as GitHub issues on `sircodemane/sennit-ai` (forms per type, `in progress` label); `docs/tickets/` is a read-only archive; work lands via PR with `gh pr merge --auto --merge` once CI passes, branch protection enforced for admins; the product's Finalize step is issue/ticket `2026-12-11-finalize-push-pr-merge.md`. Keep the `[[...]]` links that still apply.
