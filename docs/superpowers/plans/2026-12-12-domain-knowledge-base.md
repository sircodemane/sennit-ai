# Domain Knowledge Base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fill `docs/domain/` with a glossary map, seven area glossaries and the decisions still in force, following the `sme` charter.

**Architecture:** Markdown only. Task 1 makes the map, the product-wide decisions and a local check script; Tasks 2–8 seed one area each from its sources (independent of each other); Task 9 ties the map's relationships together, cross-checks terms and opens the held PR. Every task's "test" is the check script plus a source review.

**Tech Stack:** Markdown; `git grep`; a POSIX shell check script kept outside the repo's tracked files.

**Spec:** `docs/superpowers/specs/2026-12-12-domain-knowledge-base-design.md` (read its Seeding rules before any area task). Procedure: `docs/charters/sme/CHARTER.md` (read in full before Task 1).

## Global Constraints

- Formats exactly as `docs/charters/sme/CHARTER.md` rules 5, 6, 8, 9, 10: glossary `# <name>`, one or two sentences, then `**<Term>**:` + definition + `_Avoid_:`; decision `docs/domain/<area>/decisions/YYYY-MM-DD-<slug>.md` with front matter on the first lines, one field per line: `status`, `decided-by`, `summary`, `terms`, optional `supersedes`.
- Every seeded decision: `status: active` (current only, spec § Approaches). No `superseded` records in this work.
- `decided-by: user` when a committed spec or the user's recorded words state it (every committed spec counts as approved); `agent` when inferred from code or context.
- File date = when it was decided (spec date, or the date the user stated it).
- Context names the source: spec file and section, or code path, or "the user, stated on <date>". No file paths outside the repo.
- Three-part test for every decision; roughly 5–15 decisions and 10–30 terms per area, not a quota.
- Canonical terms are the code's words. Only Sennit-specific terms, no implementation detail.
- Not built yet ≠ disagreement; roadmap intentions are not recorded; a spec-vs-code disagreement is listed, never recorded.
- Out-of-scope sources: `2026-12-07-ticket-tracking-design.md`, `2026-12-11-github-issues-and-prs-design.md`, `2026-12-11-red-ci-root-causes-design.md`, `2026-12-12-charters-design.md`, `2026-12-12-domain-knowledge-base-design.md`.
- Public-safe: no personal names, emails, home-folder paths, tokens.
- Write only under `docs/domain/` (plus the plan's workspace notes). One commit per task. The PR is never set to auto-merge.

## Review Focus

1. A record that restates a superseded spec decision as active (an older spec contradicted by a newer one or the code): each area task's source review checks the newest source wins (Tasks 2–8, Step 3).
2. A `decided-by: user` record that is actually inferred: each area task lists its agent records and checks each user record names a spec section or a dated user statement (Tasks 2–8, Step 3).
3. A term in a decision's `terms:` line that no glossary defines: the check script's term cross-check (Task 1 Step 1, run in every task; full run in Task 9).
4. Front matter that a line search can't read (wrapped value, field below the title, typo in a value): the check script (Task 1).
5. Workflow terms presented as settled: Task 5's banner check.

---

### Task 1: Map skeleton, product-wide decisions and the check script

**Files:**
- Create: `docs/domain/GLOSSARY-MAP.md`, `docs/domain/decisions/*.md` (at least four)
- Create (untracked, workspace): `<workspace>/check-domain.sh`, `<workspace>/notes.md`

**Interfaces:**
- Produces: `check-domain.sh` (run from the repo root, exit 0 when clean, prints one line per problem); `notes.md` with a section per area holding `Agent records:` and `Disagreements:` lists, which Task 9 copies into the PR description. Area folder names: `agent-connection`, `sessions`, `gates`, `workflow`, `store`, `interface`, `look`.

- [ ] **Step 1: Write `check-domain.sh`** (`#!/bin/sh`, POSIX). For every file matching `git ls-files --cached --others --exclude-standard "docs/domain/*decisions/*.md"` it reports a problem when:
  - the base name doesn't match `^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]+\.md$`;
  - line 1 isn't `---`, or no closing `---` appears by line 8;
  - inside the front matter there isn't exactly one `^status: (active|superseded)$`, one `^decided-by: (user|agent)$`, one `^summary: .+`, one `^terms: .+`;
  - the front matter has any other key except `supersedes:`, or a line not of the form `key: value`;
  - a `supersedes:` path doesn't exist;
  - any name in `terms:` (comma-separated, trimmed) has no `**<name>**:` line in any `docs/domain/**/GLOSSARY.md`.
  And across `docs/domain/`: any match of `[A-Za-z]:\\|/Users/|/home/|@[a-z0-9.-]+\.(com|org)` is a problem.

- [ ] **Step 2: Prove the script fails** — create scratch `docs/domain/decisions/2026-01-01-bad.md` with `status: done` and `terms: Nope` → expected: two problem lines, exit 1. Delete it.

- [ ] **Step 3: Write `docs/domain/GLOSSARY-MAP.md`** — `# Glossary Map`, `## Contexts` with one line per area from the spec's area table (`[<Area>](./<folder>/GLOSSARY.md): <one sentence>`), and `## Relationships` holding only a line `Filled in once every area is seeded.` (Task 9 replaces it).

- [ ] **Step 4: Write the product-wide decisions** in `docs/domain/decisions/`, at least: artifacts stay out of users' repos by default (overview, 2026-12-06); every automatic action is a per-person gate, auto / ask / off (overview § Gates; the user, stated on 2026-12-05; dated 2026-12-05); cross-platform from the start, macOS, Linux and Windows equally (overview § Users and constraints); Sennit's own development workflow is not the product's design (the user, stated on 2026-12-08). Their `terms:` may only name terms some glossary will define; if a term isn't defined yet, add it to `notes.md` under "Terms owed" with the area that must define it.

- [ ] **Step 5: Run the check** — `sh <workspace>/check-domain.sh` → the only problems are undefined terms listed under "Terms owed".

- [ ] **Step 6: Commit** — `docs(domain): glossary map and product-wide decisions`.

### Tasks 2–8: One area each

Each area task has the same steps; only the area, its sources and its specific checks differ. Area tasks share nothing but Task 1's script and notes file, so they may run in any order or in parallel.

**Steps for each area task:**

- [ ] **Step 1: Read the sources** in the table below, in that order, then the code paths to confirm what's current.
- [ ] **Step 2: Write `docs/domain/<area>/GLOSSARY.md` and `docs/domain/<area>/decisions/`** following the Global Constraints and the spec's Seeding rules. Define every term `notes.md` lists as owed by this area.
- [ ] **Step 3: Source review** — for each decision: (a) the newest source agrees (Review Focus 1); (b) a `user` record names a spec section or a dated user statement in its Context (Review Focus 2); (c) it passes the three-part test. In `notes.md` under this area, list every `agent` record (path + one line) and every disagreement (the two sources + the point).
- [ ] **Step 4: Run the check** — `sh <workspace>/check-domain.sh` → no problems for this area (owed terms of other areas may remain).
- [ ] **Step 5: Commit** — `docs(domain): <area> glossary and decisions`.

| Task | Area | Sources (spec files are in `docs/superpowers/specs/`) | Code to confirm | Area-specific checks |
|---|---|---|---|---|
| 2 | `agent-connection` | overview § How Sennit talks to agents, § Harnesses; part 1 foundation § Architecture, § Sessions; `spikes/stream-json/FINDINGS.md` | `server/claude/` | Includes the CLI version tolerance decision exactly as spec rule 11 states it, `decided-by: user`, dated 2026-12-09 |
| 3 | `sessions` | part 1 § Sessions, § The "Needs you" inbox, § Notices and health; background-tasks; subagent-panel | `server/sessions/`, `shared/types.ts` | |
| 4 | `gates` | overview § Gates; part 1 § Tool gates; part 2 workflow slice § Gates | `server/gates/` | Strictness order (block, then ask, then allow) matches `docs/manual-checks.md` and the code |
| 5 | `workflow` | part 2 workflow slice; clone-per-feature; connected-workstreams; overview § The workflow, § Sennit runs the workflow | `server/workflow/`, `shared/workflow.ts` | Glossary opens with the remodel banner (spec § Workflow glossary banner, issue #33); *Feature* avoids "stream", "workstream"; *Task* avoids "ticket" |
| 6 | `store` | part 1 § Local store, § Projects; sqlite-store; browse-for-project-folder | `server/store/`, `server/db/`, `server/paths.ts` | |
| 7 | `interface` | overview § UI; part 1 § UI, § The conversation, § The "Needs you" inbox; subagent-panel; background-tasks | `web/src/` (excluding `styles/`) | Architecture decisions (one shared state for every layout, one card component) are here, not in `look` |
| 8 | `look` | visual-redesign | `web/src/styles/tokens.css`, `web/src/styles/` | No interface behaviour (what a region does) — only how it's drawn |

### Task 9: Relationships, cross-check and the held PR

**Files:**
- Modify: `docs/domain/GLOSSARY-MAP.md`

- [ ] **Step 1: Write `## Relationships`** — one bullet per real link between areas, `**<A> → <B>**: <how>`, drawn from the decisions (at least: agent connection → sessions; gates → agent connection; workflow → sessions; workflow → store; interface → sessions; look → interface).
- [ ] **Step 2: Full check** — `sh <workspace>/check-domain.sh` → exit 0, no output. `notes.md` has no "Terms owed" left.
- [ ] **Step 3: Duplicate scan** — `git grep -h "^summary:" -- "docs/domain/*decisions/*.md" | sort` and read it: no two records decide the same thing; merge or cut duplicates.
- [ ] **Step 4: Lookup smoke test** — dispatch a fresh subagent with only `docs/charters/sme/CHARTER.md` and the question "Why doesn't Sennit use a browser terminal?" → expected first line `ANSWERED`, citing an `agent-connection` or `interface` decision. And "What is a task?" → `ANSWERED` from the workflow glossary, mentioning the remodel.
- [ ] **Step 5: Commit** — `docs(domain): glossary map relationships`.
- [ ] **Step 6: Push and open the PR, held** — `git push -u origin docs/domain-knowledge-base`; `gh pr create` titled `docs(domain): seed the domain knowledge base`; the body lists per area the agent records and the disagreements from `notes.md`, and says it waits for the user's review. Do not run `gh pr merge --auto`.
- [ ] **Step 7: During review** — record the disagreements the user settles as one extra commit on the branch, before merge (spec § What the user gets to review); rerun the check.

### After merge (main session, not in the PR)

- [ ] Turn the CLI-version agent-memory note into a pointer to the `agent-connection` decision.
