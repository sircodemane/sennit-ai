# Ticket tracking for the Sennit repo

Date: 2026-12-07. Size: a small change.

## Intent

Track work on Sennit itself without Jira or Trello. The follow-up list (`.superpowers/followups.md`, git-ignored, 13 items) has grown too heavy for one file, and colleagues can't see it. Tickets are committed so everyone working on Sennit sees the same list.

Scope: this repo only. How Sennit handles artifacts in the projects people use it on (local and uncommitted by default, overview spec lines 34-35) is unchanged.

## Goals, non-goals

- Goals: one file per piece of work, a shared template, a quick way to see what's open, nothing to install.
- Non-goals: a board UI, assignees, priorities beyond what a ticket says in words, integration with Sennit's own part 2 tickets.
- Anti-goal: anything that makes two colleagues on separate branches collide when they both add a ticket.

## Approaches

- **A. One file per ticket, status in a header (picked by the user).** The file never moves, so links and `git log` stay clean. Seen through grep or a small script.
- B. Folders by status (`open/`, `done/`), moved with `git mv`. Visible with `ls`, but each status change is a rename that breaks links. Not picked.
- C. `git-bug`. Issues live in git internals, not readable files, and everyone must install it. Dropped.

## Design

- `docs/tickets/`, next to the other docs (the user's choice). One Markdown file per ticket, named `YYYY-MM-DD-<topic>.md` (date it was opened, short kebab-case topic). No sequence numbers: two branches would both create the same next number. A ticket is referred to by its file name.
- Header (YAML front matter):
  - `title`: one line.
  - `type`: `bug`, `qol` (quality of life), `feature` or `check` (a check still to run).
  - `status`: `open`, `doing`, `done` or `dropped`.
  - `found`: the date, and how it was found (for example "manual check #9").
  - `closed`: the date and the commit, added when the status becomes `done` or `dropped`.
- Body sections, from the shape the follow-up items already have: **What happens** (or **Now**, for something that isn't a bug), **Why** (with `file:line` references), **Want**, **Evidence** (session ids, log times; optional), **Test first** (optional), **Notes** (optional).
- `docs/tickets/README.md` says how to add, update and close a ticket. `docs/tickets/_template.md` is the template to copy.
- `npm run tickets` prints open and doing tickets as a table (status, type, file, title), read from the headers. `npm run tickets -- --all` includes closed ones. A plain Node script with no dependencies, in `scripts/`.

## Migration

- Each item in `.superpowers/followups.md` becomes a ticket, with its text kept. Items already done stay done. "Checks still to run" become `check` tickets.
- `.superpowers/followups.md` is replaced with a one-line pointer to `docs/tickets/`.
- My call: manual check runs are records, not tickets, and can now be committed. They go to `docs/manual-runs/YYYY-MM-DD-<os>.md`, starting with the 2026-12-07 Windows run. The instruction in `docs/manual-checks.md` to tick a copy "outside the repo" changes to point there.

## Left to the builder

The script's exact output format, and the wording of `docs/tickets/README.md`.
