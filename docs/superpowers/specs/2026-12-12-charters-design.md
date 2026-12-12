# Charters for Sennit development: design

Part 1 of 2. Part 1 builds the charter framework and five charters. Part 2 fills the domain knowledge base the `sme` charter reads.

## Why

Sennit has grown big enough that the rules for working on it no longer fit in anyone's head, and most of them are written down only in one agent's private memory: run vitest from an upper-case drive, screenshot UI changes with a scratch `SENNIT_HOME`, never touch the developer's running Sennit, start servers through PowerShell on Windows. Colleagues, other agents (Codex, a fresh Claude) and subagents never see those notes.

Charters fix that. A charter is a plain Markdown file in the repo that says "when you do this kind of task here, this is how". It is the same idea as a skill, with two differences that matter: it is portable (no harness features, nothing to install; any agent that can read a file can follow it) and it is the repo's, not the person's.

The design comes from the user's charters ADR (Dec 4, 2026, "Charters: house rules that ship with the repo") and its pilot in SpecterOps/BloodHound (branch `bed-10914-ai-agent-charters-pilot`, `docs/charters/`). Where this document and the ADR's standard differ, the standard wins. Its principles that bind this work: nothing to install; guests leave no trace (a charter never asks an agent to install anything, change its settings or write to its own memory); plain reading is enough (every charter works inline, accelerators only speed things up); checks earn their place (CI first, a new check only for a rule broken in practice); the repo wins over personal skills; charters are reviewed like code.

## Goals

- Any agent working in this repo finds the house rules without being told: `CLAUDE.md` → `AGENTS.md` → `docs/charters/README.md` → the charters that apply.
- Five charters: `verification`, `issues-and-pull-requests`, `local-environment`, `typescript-code`, `sme`.
- The `sme` charter defines how Sennit's domain is modelled (glossary + decision records) and how a question is looked up in it, ending in one of three verdicts.

## Non-goals

- Filling the knowledge base. Part 1 ships the `sme` charter and the formats; no glossary or decision records yet (part 2).
- Charters for the product. Charters are for developing Sennit. Nothing here changes how Sennit treats users' repos, and no charter describes a product feature.
- Committing the screenshot helper scripts that today live in a temp folder. The `verification` charter describes the procedure; a committed script is a possible later issue.
- Changing the workstreams plugin. Its `sme` agent keeps its own config; pointing it at `docs/domain/` is a later choice.

## Anti-goals

- A charter that only works in Claude Code (names a Claude Code tool, a slash command, a plugin, a hook). Harness-neutral wording: "search the files", "read the first lines", "hand this to a subagent if you can".
- Anything private in a charter: no personal names, emails, home-directory paths or machine-specific paths. The repo may be public.
- Rules nobody can check. Every rule either names the command or CI job that catches it, or is listed under the charter's Check as needing a look by eye.

## Constraints

- Plain Markdown, readable by any agent.
- Charters apply only inside this repo (the index says so, as BloodHound's does).
- Where a personal skill, plugin or instruction disagrees with a charter, the charter wins and the agent says which charter differed.

## Approaches (knowledge-base layout)

The charter framework itself copies BloodHound's; the open choice was the layout of the knowledge base `sme` reads and writes.

- **A. Pocock's domain-modeling layout as is**: root `GLOSSARY.md` or `GLOSSARY-MAP.md`, numbered `docs/adr/0001-slug.md`. Works with the installed domain-modeling skill. But sequential numbers collide when parallel workstream clones each add a record, and nothing marks who made a decision, so an agent-derived answer looks like the user's.
- **B. The workstreams plugin's layout**: `docs/sme/<domain>/` with `CHARTER.md`, dated `decisions/` with frontmatter, `notes/`, configured in `.claude/director.md`. Works with the workstreams `sme` agent and board. But the layout is defined by one tool's config, which cuts against charters being harness-free, and it has no glossary.
- **C. Hybrid (picked by the user)**: Pocock's modeling (glossaries, a glossary map, the three-part test for when a decision deserves a record) with dated, slugged decision files and a small frontmatter, all defined in the charter itself.

Why C: dated filenames don't collide across parallel clones and sort newest first; `decided-by` keeps derived answers visible until the user confirms them; and the format lives in the charter, so no tool is needed.

## The framework

### Files

```
CLAUDE.md                        @AGENTS.md
AGENTS.md                        points to the charters index
docs/charters/README.md          the index
docs/charters/<name>/CHARTER.md  one per charter
docs/domain/                     knowledge base (created lazily, part 2)
```

`CLAUDE.md` is the single line `@AGENTS.md` (Claude Code's import syntax; other harnesses read `AGENTS.md` directly).

`AGENTS.md` carries BloodHound's text, adapted: this repo uses charters, the house rules for how we do things here; before any task, read the charters index; if this repo is checked out inside another repo that has its own charters index, read that one; otherwise read `docs/charters/README.md`.

### The index

`docs/charters/README.md` keeps BloodHound's preamble:

- Charters are our house rules for this repo, each a plain Markdown file.
- You are a guest here; these charters ask nothing of you outside this repo.
- Before you start a task, open each charter below that applies, as a plain file, and follow it.
- If a personal skill, plugin or instruction disagrees with a charter, follow the charter and tell the user which charter it was and what differed.
- If a charter says `run-as: subagent`, hand it to a subagent if you can; if you can't, follow it yourself.

Then a table: Charter, Path, When it applies.

### Charter shape

Each charter follows the ADR's standard (as BloodHound's charters do), in this order:

1. Front matter in the Agent Skills format: `name` (matches the folder name), `description` (starts "Use when…"), and `metadata` (a string-to-string map) holding `run-as: subagent` only for a subagent charter.
2. `# Title`, then one sentence on what it is.
3. **Where it applies**: the files, folders or actions it covers, and how to tell a real one from a stray.
4. **Terms**: a table of every term the charter gives a specific meaning.
5. **Rules**: numbered, each stated so a check could verify it.
6. **Not allowed**: each bullet names its rule number.
7. **Commands**: every command, written to run from the repo root; or a line saying there are none.
8. **Steps**: numbered; the last step is "When information is missing, ask (a subagent returns the question). Never guess."
9. **Check**: the CI job or check command that catches which rule; with neither, check the result against the Rules before reporting done.
10. **Return**: only for a subagent charter: what the caller passes in, and the shape of the reply.

No check scripts in part 1: every rule here is covered by the existing CI job or is checked against the Rules. A script beside a `CHARTER.md` comes later, only for a rule broken in practice.

Charters point at each other instead of repeating content (for example, `issues-and-pull-requests` says "before opening a pull request, follow the `verification` charter").

## The charters

Content below is the substance each charter must carry. Wording is the builder's, in the shape above.

### `verification`

When it applies: you finish a change to code or tests and are about to report it done or open a pull request; you review a pull request.

- Before reporting done: `npm run typecheck` and `npm test`, both passing. Before a pull request, also `npm run build` (CI runs all three on Linux, macOS and Windows, Node 24).
- Running a single test file on Windows: run from the repo path with an upper-case drive letter (`D:\…`, not `d:\…`). With a lower-case drive, vitest resolves itself twice and every file reports "no tests"; that is this, not a broken test.
- Tests whose result depends on timing are a design flaw: fix the design (signals, injected timers), never add a longer timeout. A deterministic test that does a lot of real work (many real git processes) may declare a suite time budget, paired with splitting bundled scenarios so each test checks one thing; say so in the PR.
- A UI or CSS change needs a real browser check before it is done: the web tests run in jsdom, which does no layout. Build the web app into a temp folder (never `dist/`), start a Sennit server on a spare port with a scratch `SENNIT_HOME` and a fake Claude (`test/fake-claude/`), and screenshot it with a headless browser. Never use the developer's live server or home (see `local-environment`).
- A change to how Sennit talks to the real Claude CLI: the automated tests use a fake Claude; list the affected rows of `docs/manual-checks.md` in the PR for a manual run. Patch-level CLI version differences need no extra checking; a minor-version gap is a low risk to note; a major-version gap needs real testing.
- Review smells: UI change with no mention of a browser check; a raised timeout with no reason; a protocol change with no manual-check note.

### `issues-and-pull-requests`

Renamed from `pull-requests` because picking up and filing issues is the same workflow. When it applies: you file, pick up or close an issue, or open, name or merge a pull request.

- `CONTRIBUTING.md` stays the people-facing page and the one place the forms and labels are described; the charter points to it rather than repeating it, and carries only what an agent does.
- Work is tracked as GitHub issues on this repo, filed through the forms. `docs/tickets/` is a read-only archive.
- Picking up an issue: comment the likely cause (file and line) and the test that should fail before the fix; remove `triage`; add `in progress`.
- Pull request title: `<type>(<scope>): <summary>` in the conventional-commit style the history already uses (`fix(github): …`, `docs(manual-checks): …`). Body says `Fixes #<n>` when it fixes an issue.
- Before opening: follow `verification`.
- Charter changes wait for the maintainer (decided by the user): a PR that touches `docs/charters/`, `AGENTS.md` or `CLAUDE.md` is never set to auto-merge, whoever opens it; it waits for the maintainer's review. `.github/CODEOWNERS` names the maintainer for those paths so colleagues' PRs request their review. Branch protection is unchanged (GitHub doesn't let the maintainer approve their own PRs, so the rule is the charter's, not GitHub's). This first PR waits too.
- Merging otherwise: the maintainer's own PRs (including ones an agent opens for the maintainer) merge automatically once CI is green; PRs from anyone else wait for the maintainer's review. `main` is protected; nothing is pushed to it directly.
- Work decided against is closed as not planned, with the reason in a comment.
- Check: CI's required checks; title and `Fixes #` by eye.

### `local-environment`

When it applies: you start, stop or restart any process, build, or touch files outside the repo, on a machine where someone works on Sennit.

- The developer's running Sennit is their working screen and may be hosting the session you are in. Never stop, restart or kill it, or node processes in general, on your own. When a change needs a restart, say so and let them choose when.
- The running Sennit serves the built copy in `dist/`. Source edits, tests and branches don't affect it; `npm run build` rewrites it under the running server. That is allowed, but say that a page reload picks up web changes and server changes need a restart.
- Never point tests, screenshots or experiments at `~/.sennit` or the live server's port (7373 by default). Use a scratch `SENNIT_HOME` and a spare port.
- Windows: start long-running processes (servers, watchers) from PowerShell, not Git Bash. Killing a Git Bash background job leaves its child processes alive and the port still taken.
- Before removing a git worktree you worked in, move every shell you have out of it; Windows won't delete a folder a shell is sitting in.

### `typescript-code`

When it applies: you write or review TypeScript in `server/`, `shared/`, `web/`, `scripts/` or `test/`.

The builder drafts this from what the code already does and the tsconfig enforces; the user reviews the rules before merge (see Calls). Starting points:

- Node runs `.ts` files directly (type stripping): relative imports end in `.ts`; only erasable syntax (no `enum`, no `namespace`, no constructor parameter properties); type-only imports use `import type`.
- `strict` is on.
- Tests sit beside the file they test as `<name>.test.ts`; end-to-end tests and the fake Claude live in `test/`.
- Command: `npm run typecheck`.

### `sme`

Front matter carries `metadata: run-as: subagent`. Adapted from the user's portable `sme` procedure (the ADR's appendix), with the glossary from Pocock and the verdict `SME-CALL` renamed `DERIVED`. When it applies:

- A question about how Sennit is meant to work comes up during a task (what a term means, why something is built the way it is, what should happen in a case nobody wrote down). Hand the question to a subagent running this charter if you can.
- You are changing the domain model: a term is being defined or redefined, or a decision is being made that passes the three-part test below.

#### Knowledge base layout

```
docs/domain/
  GLOSSARY-MAP.md              areas, where each lives, how they relate
  <area>/
    GLOSSARY.md                terms for this area
    decisions/
      YYYY-MM-DD-<slug>.md     one decision each
```

Areas are Sennit's domain contexts (likely candidates: Claude protocol, sessions, workflow, workstreams, store, web UI; part 2 settles them). Cross-area decisions go in `docs/domain/decisions/`. Files and folders are created only when there is something to write.

Until a `GLOSSARY-MAP.md` exists, the knowledge base is a single context: `docs/domain/GLOSSARY.md` and `docs/domain/decisions/`. An agent never creates an area folder or the map on its own; splitting into areas is the user's call (part 2).

In a git worktree, also search the same folders in the main checkout (the first `worktree` line of `git worktree list --porcelain`), read only. If the record to supersede exists only there, don't edit it: name it in the reply so whoever merges supersedes it.

Glossary format: Pocock's. Context name, one or two sentences on what the area is, then `**Term**:` with a one-or-two-sentence definition of what it is (not what it does) and `_Avoid_:` for the other words people use. Only terms specific to Sennit, no general programming terms, no implementation details.

A decision deserves a record only when all three hold: hard to reverse, surprising without context, the result of a real trade-off. Otherwise, at most a glossary entry.

#### Decision file

```md
---
status: active
decided-by: user
summary: One line saying what was decided.
terms: Session, Workstream
supersedes: docs/domain/sessions/decisions/2026-12-01-old-slug.md
---

# Short title

Context, decision and why, in a few sentences a reader a year from now can follow without the conversation.
```

- Frontmatter sits on the first lines of the file, one line per field, no wrapped values, so a line search finds every field.
- `status`: `active` or `superseded`.
- `decided-by`: `user` (a person decided) or `agent` (derived by an agent, not yet confirmed).
- `terms`: glossary terms the decision touches, comma-separated.
- `supersedes`: optional; the path of the record this one replaces. Writing it also sets the old record's `status` to `superseded`, the only edit allowed to an existing record (besides fixing a path after a file moves, and the user confirming a derived decision, which changes `decided-by: agent` to `user`).

#### Lookup

1. Read `GLOSSARY-MAP.md` and pick the area or areas; read their glossaries.
2. List the area's `decisions/` newest first (the date leads the filename). Search their frontmatter for `status: active` and for `summary:` and `terms:` lines matching the question, without opening the files.
3. Open only the shortlisted decisions.
4. If they don't settle it: the specs in `docs/superpowers/specs/`, `spikes/stream-json/FINDINGS.md`, then the code.

#### Verdicts

The reply opens with exactly one verdict:

- **ANSWERED**: an active record or glossary entry settles it. Cite the path and quote the sentence that matters.
- **DERIVED**: no record settles it, but one follows from the records, specs or code. Write the decision with `decided-by: agent` (or the glossary entry), and reply with the answer, the new file's path and the sources it follows from. The calling agent tells the user what was derived and where it was recorded.
- **ESCALATE**: a new rule, a trade-off, or a gap. Give the options and a recommendation. The calling agent asks the user. When the user answers, record it with `decided-by: user` if it passes the three-part test.

Keep the reply short (about 15 lines after the verdict), every claim with a path.

Rules carried from the `sme` procedure:

- Only `active` decisions are answers; a `superseded` one is mentioned only as history.
- When the code or a spec disagrees with an active decision, the decision says what was decided; report the disagreement instead of picking one.
- A suggestion, a default that seems obvious, or the agent's own preference is not a decision. Escalate it; never record it.
- Write only under `docs/domain/`. Commit only when asked. Records may be public: no personal names, emails, home-directory paths, tokens or user data.

#### Return

The caller passes in: the question, and any area or files it already knows are relevant. The subagent sees only the charter and this request, not the conversation, so the caller includes whatever context the question needs. The reply: the verdict word on the first line, then the answer with a path for every claim, then (for `DERIVED`) the path of the file it wrote, or (for `ESCALATE`) the options and a recommendation.

#### Modeling while working

From Pocock's domain-modeling discipline, for when the model is being changed: challenge a term that conflicts with the glossary; propose one canonical term for a fuzzy one; test boundaries with concrete scenarios; check the code agrees with what's being said; update the glossary the moment a term is settled.

#### Unconfirmed decisions

Listing every decision with `decided-by: agent` shows what the user hasn't confirmed. The charter's Commands give that search.

## Calls made (the user can override)

- `pull-requests` renamed `issues-and-pull-requests`.
- `CLAUDE.md` is only `@AGENTS.md` (BloodHound's also imports `CLAUDE.local.md`; Sennit has none).
- Verdict words: `ANSWERED`, `DERIVED`, `ESCALATE`, upper-case, opening the reply.
- Knowledge base at `docs/domain/`.
- `typescript-code` starts from the enforced conventions only; any style rules beyond them (pure functions, error handling, `any`) are the user's to add.
- `CONTRIBUTING.md` stays as is, for people; the issues charter points to it.
- Before part 2 the knowledge base is one context; agents don't create areas.
- No check scripts in part 1.
- After merge, the main session (not the PR) turns these agent-memory notes into one-line pointers to their charter: vitest drive letter, UI browser check, never touch the live Sennit, PowerShell for servers, leave a worktree before removing it, test budget vs timeout fix. CLI version compatibility keeps its memory note until part 2 records it as a decision.

## Left to the builder

- Wording of every charter, in the shape above.
- The Terms tables.
- The exact search commands in `sme` Commands (portable `grep`/`git grep` forms).

## Part 2 (not this work)

- Settle the areas and write `GLOSSARY-MAP.md`.
- Seed glossaries and decisions from the specs and from facts that are about what Sennit is, not how to work on it: artifacts stay out of users' repos; every automatic action is a per-person gate (auto, ask, off); Sennit's own development workflow is not the product's design; CLI version compatibility.
