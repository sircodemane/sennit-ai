# Ticket Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Committed one-file-per-ticket tracking for Sennit's own work in `docs/tickets/`, with `npm run tickets` to list them, and the follow-up list migrated into it.

**Architecture:** Tickets are Markdown files with a small YAML-style header. A dependency-free TypeScript script, run by Node's built-in type stripping, reads the headers and prints a table. Migration is a docs task.

**Tech Stack:** Node ≥ 22.18 (runs `.ts` directly, as `dev:server` does), Vitest, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-07-ticket-tracking-design.md`

## Global Constraints

- Folder `docs/tickets/`. File names `YYYY-MM-DD-<topic>.md`, kebab-case topic. No sequence numbers.
- Header keys: `title`, `type` (`bug` | `qol` | `feature` | `check`), `status` (`open` | `doing` | `done` | `dropped`), `found`, `closed` (only when done or dropped).
- Body sections: **What happens** (or **Now**), **Why**, **Want**, then optional **Evidence**, **Test first**, **Notes**.
- `npm run tickets` shows `open` and `doing`; `npm run tickets -- --all` shows every ticket.
- No dependencies added. This is the Sennit repo's own tracking; Sennit's product behaviour is unchanged.

## Review Focus

1. Windows line endings: a ticket saved with CRLF must parse the same as LF (colleagues on macOS/Linux, the user on Windows).
2. A ticket with no header, or a `status`/`type` outside the allowed values, must not crash the script or disappear: it is listed with a warning, whatever the filter, and the script exits 1.
3. A title containing `: ` or wrapped in quotes keeps its full text, without the quotes.
4. `README.md` and `_template.md` in the folder are not tickets.
5. An empty or missing `docs/tickets/` prints "No open tickets." (or "No tickets." with `--all`), not a stack trace.

---

### Task 1: The ticket lister

**Files:**
- Create: `scripts/tickets.ts`
- Test: `scripts/tickets.test.ts`
- Modify: `package.json` (script `"tickets": "node scripts/tickets.ts"`), `tsconfig.json` (add `"scripts"` to `include`)

**Interfaces:**
- Produces:
  - `type Ticket = { file: string; title: string; type: string; status: string; problems: string[] }`
  - `parseTicket(file: string, text: string): Ticket`. `problems` lists what's wrong ("no header", "unknown status 'x'", "unknown type 'x'", "missing title"); empty when valid.
  - `readTickets(dir: string): Ticket[]`. Every `*.md` except `README.md` and `_template.md`; `[]` when the folder is missing. Sorted by status (`doing`, `open`, `done`, `dropped`, then invalid), then file name.
  - `formatTable(tickets: Ticket[], all: boolean): string`. Columns status, type, file, title, padded to the widest value. Without `all` it keeps `open`, `doing` and any ticket with problems. Prints `⚠ <file>: <problems joined by "; ">` lines under the table. Empty result: `No open tickets.` / `No tickets.`
  - `main(argv: string[], dir?: string): number`. Prints, returns the exit code (1 if any ticket has problems). Run only when the file is the entry script (compare `import.meta.url` to `process.argv[1]`, as `server/cli.ts` does with `isMain`).

- [ ] **Step 1: Write the failing tests** in `scripts/tickets.test.ts` (temp dirs via `fs.mkdtempSync(path.join(os.tmpdir(), 'tickets-'))`):
  - `parses the header`: `parseTicket('2026-12-07-a.md', '---\ntitle: Stop shows as failed\ntype: bug\nstatus: open\nfound: 2026-12-06\n---\n\nbody')` → `{ file: '2026-12-07-a.md', title: 'Stop shows as failed', type: 'bug', status: 'open', problems: [] }`.
  - `CRLF parses like LF`: the same text with `\r\n` gives an equal result.
  - `title keeps colons and drops quotes`: `title: "Gate: ask before push"` → `'Gate: ask before push'`.
  - `reports problems instead of throwing`: no header → problems `['no header']`; `status: later` → contains `"unknown status 'later'"`; `type: chore` → contains `"unknown type 'chore'"`.
  - `skips README and the template`: a dir with `README.md`, `_template.md` and one ticket → `readTickets` returns only the ticket.
  - `missing folder is empty`: `readTickets(join(tmp, 'nope'))` → `[]`.
  - `sorts doing, open, done, dropped`: four tickets → statuses in that order.
  - `default view hides closed but keeps broken`: `formatTable` without `all` contains the open and the invalid ticket's files and not the done one; it contains `⚠ `.
  - `empty messages`: `formatTable([], false)` → `'No open tickets.'`; `formatTable([], true)` → `'No tickets.'`.
  - `exit code`: `main([], dirWithBrokenTicket)` → `1`; `main([], dirWithValidTickets)` → `0`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run scripts/tickets.test.ts`
  Expected: FAIL, cannot find module `./tickets.ts`.

- [ ] **Step 3: Implement `scripts/tickets.ts`** to the interfaces above. Header parsing: the text (CRLF normalised to LF) must start with `---\n`; read lines up to the next `---` line; each line splits at the first `: `; trim, and strip one pair of matching surrounding `"` or `'`. Use only `node:fs`, `node:path`, `node:url`.

- [ ] **Step 4: Run the tests and see them pass**
  Run: `npx vitest run scripts/tickets.test.ts`
  Expected: all pass.

- [ ] **Step 5: Add the npm script and typecheck coverage**, then run `npm run typecheck` (clean) and `npm run tickets` (prints `No open tickets.`, exit 0, since `docs/tickets/` doesn't exist yet).

- [ ] **Step 6: Commit**
  ```bash
  git add scripts/tickets.ts scripts/tickets.test.ts package.json tsconfig.json docs/superpowers/specs/2026-12-07-ticket-tracking-design.md docs/superpowers/plans/2026-12-07-ticket-tracking.md
  git commit -m "feat: npm run tickets lists the repo's work tickets"
  ```

### Task 2: The tickets folder and the migration

**Files:**
- Create: `docs/tickets/README.md`, `docs/tickets/_template.md`, one ticket per item of `.superpowers/followups.md`, `docs/manual-runs/2026-12-07-windows.md`
- Modify: `docs/manual-checks.md` (the "Keep this file unticked" sentence), `.superpowers/followups.md` (git-ignored; becomes a pointer)
- Delete: `.superpowers/manual-runs/2026-12-07-windows.md` (git-ignored; moved, not lost)

**Interfaces:**
- Consumes: `npm run tickets` from Task 1, as the check that every ticket parses.

- [ ] **Step 1: Write `docs/tickets/_template.md`** with the header keys from Global Constraints (placeholder values, `status: open`, a comment that `closed: YYYY-MM-DD, <commit>` is added on closing) and the body sections as `##` headings, each with a one-line hint of what goes there. Its own header must parse, so the template shows real allowed values.

- [ ] **Step 2: Write `docs/tickets/README.md`**: what this folder is (Sennit's own work, committed; not how Sennit treats other projects' artifacts), how to add a ticket (copy the template, name it by today's date and topic), how to change status and close (`closed:` line; `dropped` for work decided against, with the reason in Notes), and `npm run tickets` / `-- --all`.

- [ ] **Step 3: Migrate each item of `.superpowers/followups.md`** to its own ticket. Keep the text; move the bold line into `title`, the "Found in …" clause into `found`, and the sub-bullets into the matching sections ("Now"/"What happens", "Why", "Want", others under Evidence or Notes). Type from the list's section (Bugs → `bug`, Quality of life → `qol`, Features → `feature`, Checks still to run → `check`). Name each file by the date it was found. Items already ticked become `status: done` with `closed:` set to that date. The Windows manual-check run item points to `docs/manual-runs/2026-12-07-windows.md`.

- [ ] **Step 4: Move the run record**: `.superpowers/manual-runs/2026-12-07-windows.md` → `docs/manual-runs/2026-12-07-windows.md`; fix its pointer line to name `docs/tickets/` instead of `.superpowers/followups.md`. In `docs/manual-checks.md`, the run copy goes to `docs/manual-runs/YYYY-MM-DD-<os>.md` instead of "a place outside the repo".

- [ ] **Step 5: Replace `.superpowers/followups.md`** with one line: `Moved to docs/tickets/ (committed), 2026-12-07. Run npm run tickets.`

- [ ] **Step 6: Verify**
  Run: `npm run tickets -- --all`
  Expected: one row per migrated item, no `⚠` lines, exit 0. Then `npm run tickets` shows only the open ones. The row count equals the number of items counted in the old list during Step 3 (it's untracked, so count it before Step 5 replaces it).

- [ ] **Step 7: Commit**
  ```bash
  git add docs/tickets docs/manual-runs docs/manual-checks.md
  git commit -m "docs: track Sennit's own work in docs/tickets"
  ```
