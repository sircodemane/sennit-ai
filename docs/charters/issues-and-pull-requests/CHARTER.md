---
name: issues-and-pull-requests
description: Use when you file, pick up or close an issue in this repo, or open, name, merge or review a pull request. Covers labels, titles, issue links and when a pull request may merge.
---

# Issues and pull requests

This is how work is tracked as GitHub issues in this repo, and how a change lands through a pull request.

## Where it applies

-   Any issue you file, pick up or close on this repo's GitHub.
-   Any pull request you open, name, merge or review for this repo.
-   `CONTRIBUTING.md` is the page for people. It describes the issue forms and the labels, and this charter does not repeat it. Read it for those.
-   Not `docs/tickets/`. That folder is a read-only archive of work from before issues; never add to it or edit it.

## Terms

| Term            | Meaning                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Form            | One of the issue templates on GitHub's New issue page: Bug, Enhancement or QA test. `CONTRIBUTING.md` describes each.                    |
| `triage`        | The label on an issue nobody has looked at yet.                                                                                          |
| `in progress`   | The label on an issue someone is working on.                                                                                             |
| Maintainer      | The repo's owner, named in `.github/CODEOWNERS`.                                                                                        |
| Type            | The word that starts a pull request title, such as `fix`.                                                                                |
| Scope           | The area in parentheses after the type, such as `github` in `fix(github): …`. Optional.                                                  |
| Charter change  | A pull request that adds, changes or removes anything under `docs/charters/`, or changes `AGENTS.md`, `CLAUDE.md` or `.github/CODEOWNERS`. |
| Auto-merge      | GitHub merging a pull request on its own once its required checks pass, set with `gh pr merge --auto`.                                  |

## Rules

1. File new work as an issue through a form. Write what happens now and what you want instead.
2. When you pick up an issue, add a comment with the likely cause (file and line) and the test that should fail before the fix. Then remove `triage` and add `in progress`.
3. Write a pull request title as `<type>(<scope>): <summary>`, or `<type>: <summary>` with no scope. Start the summary with a lower-case letter, and end it with no full stop.
4. `<type>` is one of `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`.
5. A pull request that fixes an issue says `Fixes #<number>` in its description, so merging it closes the issue.
6. Before you open a pull request, follow the `verification` charter.
7. A charter change never uses auto-merge, whoever opens it. It waits for the maintainer's review.
8. Any other pull request from the maintainer, including one an agent opens on the maintainer's behalf, uses auto-merge and merges once CI passes. A pull request from anyone else never uses auto-merge and waits for the maintainer's review. You work for the maintainer only when the GitHub login you work under is the one `.github/CODEOWNERS` names.
9. Never push to `main` directly. Every change reaches `main` through a pull request.
10. Close work decided against as "not planned", with the reason in a comment.

## Not allowed

-   Setting auto-merge on a charter change (rule 7).
-   Setting auto-merge on, or merging, someone else's pull request without the maintainer's review (rule 8).
-   Pushing to `main` (rule 9).
-   A type outside the list in rule 4.
-   Starting work on an issue that still has `triage`, with no comment on its cause (rule 2).
-   Adding to or editing `docs/tickets/` (Where it applies).

## Commands

Run each command from the repo root.

| Command                                     | What it does                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `gh issue create`                           | Files an issue. Prefer the forms on GitHub; from the command line, follow the form's headings.     |
| `gh issue edit <n> --remove-label triage --add-label "in progress"` | Marks an issue as picked up (rule 2).                                      |
| `gh pr create`                              | Opens a pull request for the current branch.                                                       |
| `gh pr merge <n> --auto --merge`            | Sets auto-merge (rule 8). Never for a charter change (rule 7).                                     |
| `git diff --name-only origin/main...HEAD`   | Lists the files your branch changes, to tell whether it is a charter change (rule 7).              |
| `gh api user --jq .login`                   | Prints the GitHub login you work under, to compare with `.github/CODEOWNERS` (rule 8).             |

## Steps

Picking up an issue:

1. Read the issue. Find the likely cause and the test that should fail first.
2. Comment both, and change the labels (rule 2).

Opening a pull request:

1. Do what the `verification` charter requires before opening a pull request (rule 6).
2. Write the title (rules 3 and 4) and the description, with `Fixes #<number>` when it fixes an issue (rule 5).
3. Check whether it is a charter change (`git diff --name-only origin/main...HEAD`), and whose pull request it is (`gh api user --jq .login` against `.github/CODEOWNERS`).
4. Open the pull request with `gh pr create`.
5. Set auto-merge only when it is not a charter change and you work for the maintainer (rule 8). Otherwise tell the user it waits for the maintainer's review (rule 7).
6. When information is missing, ask (a subagent returns the question). Never guess.

## Check

CI must pass before anything merges, and `main` accepts no direct pushes. For a charter change, `.github/CODEOWNERS` asks the maintainer to review when someone else opens it. GitHub does not stop auto-merge on a charter change the maintainer's own account opens, so check rule 7 by eye, along with the title (rules 3 and 4) and the `Fixes` line (rule 5).
