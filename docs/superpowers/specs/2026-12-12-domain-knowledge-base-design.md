# Domain knowledge base (charters part 2): design

Part 1 (`2026-12-12-charters-design.md`, merged in PR #30) built the charters and the `sme` charter, which defines `docs/domain/`. This part fills it.

## Why

Sennit's decisions are spread across 13 specs written over a week, and its words have drifted: the overview speaks of streams, workstreams and tickets; the code says feature and task. An agent reading the overview today uses the wrong words or thinks there are two concepts where there is one, and a question about why something works the way it does means re-reading specs or asking the user. As colleagues and parallel workstreams join, agents need one place that answers, so they stop contradicting or re-asking settled decisions. The `sme` charter is the procedure; this is its content.

## Goals

- A glossary map, seven areas each with a glossary, and the decisions still in force, so a typical question about Sennit comes back `ANSWERED` from a record.
- Canonical terms that match the code, with the drifted words under `_Avoid_`.
- Every seeded record traceable to its source, and every inference visible (`decided-by: agent`).

## Non-goals

- Remodelling features, tasks and workstreams. The user wants to remodel them from the ground up (issue #33). This work records the model as the code has it.
- How we develop Sennit. The specs for ticket tracking, GitHub issues and PRs, the red-CI fixes and the charters are about our workflow, not the product; they belong to the charters and are not sources here.
- Code structure below the level of a decision (how components or modules are organised).
- Changing any code, spec or charter.
- A check script for records (checks earn their place; part 1's rule).

## Anti-goals

- Inventing decisions. A record states what a spec, the user, or the code establishes; anything inferred is marked `agent`. A suggestion or an obvious default is not recorded (`sme` rule 12).
- Restating specs. A record is a few sentences on context, decision and why; the spec keeps the detail.
- Implementation detail in a glossary.
- Picking a side when a spec and the code disagree. Disagreements go to the user.

## Constraints

- Follow `docs/charters/sme/CHARTER.md` exactly: layout, glossary format, three-part test, decision file format and front matter, public-safe.
- The user creates areas and the map (`sme` rule 3). This design is that decision: the user chose the seven areas below on 2026-12-12.
- The PR is held for the user's review even though `docs/domain/` is not a charter path: every record states the user's decisions.

## Approaches

**History vs. current only.** Recording every replaced decision as `superseded` keeps the full trail but roughly doubles the records and mostly preserves noise. Recording only what is in force is smaller but loses "why not X". **Picked (user, 2026-12-12): current only**, with rejected alternatives that are easy to re-propose (the browser terminal, the Agent SDK library, a long-running lead agent) carried in the current decision's Why.

**One UI area vs. two.** One area would mix the interface with visual style and crowd its glossary. **Picked (user): two**, `interface` (what the user sees and does, and the architecture behind it) and `look` (visual style).

## The areas

| Area | Folder | Covers | Main sources |
|---|---|---|---|
| Agent connection | `docs/domain/agent-connection/` | How Sennit talks to Claude Code: headless sessions over stream-json, the control protocol, normalized events, decisions (permission prompt, gate ask, question), finding and starting the CLI, CLI version tolerance, process trees | overview § How Sennit talks to agents, § Harnesses; part 1 § Sessions, § Architecture; `spikes/stream-json/FINDINGS.md`; `server/claude/` |
| Sessions | `docs/domain/sessions/` | Sessions and their life: states, resume, crash repair, interrupting and steering, the inbox and what lands in it, notices, background tasks, subagents | part 1 § Sessions, § The "Needs you" inbox, § Notices and health; background-tasks; subagent-panel; `server/sessions/` |
| Gates | `docs/domain/gates/` | Gates as per-person settings enforced in code: tool gates, rules and their strictness order, project overrides, workflow gates | overview § Gates; part 1 § Tool gates; part 2 slice § Gates; `server/gates/` |
| Workflow | `docs/domain/workflow/` | Features, tasks, clones, messages between features, the assessor, the runner, stages, prompts | part 2 slice; clone-per-feature; connected-workstreams; overview § The workflow; `server/workflow/` |
| Store | `docs/domain/store/` | What Sennit keeps and where: the local store, `SENNIT_HOME`, SQLite, projects, settings, artifacts outside users' repos | part 1 § Local store, § Projects; sqlite-store; browse-for-project-folder; `server/store/`, `server/db/` |
| Interface | `docs/domain/interface/` | What the user sees and does: layout A and its regions, the inbox, cards, panels, "change layout", and the architecture behind it (one shared state, one card component) | overview § UI; part 1 § UI, § The conversation, § The inbox; subagent-panel; background-tasks; `web/src/` |
| Look | `docs/domain/look/` | Visual style: themes, accent, tokens, density, typography, how regions are drawn | visual-redesign; `web/src/styles/tokens.css` |

Product-wide decisions go in `docs/domain/decisions/`. At least these four, from the overview and the user's stated rules: artifacts stay out of users' repos by default; every automatic action is a per-person gate; cross-platform from the start (macOS, Linux and Windows equally); our own development workflow is not the product's design. Product-wide terms go in the area that owns them; the map's Relationships section links areas.

### The map

`docs/domain/GLOSSARY-MAP.md` in the `sme` charter's format: one line per area (link, one sentence), then Relationships between areas (for example: Agent connection → Sessions: sessions are built on connections and receive their events and decisions; Gates → Agent connection: tool gates act through the `PreToolUse` hook).

### Workflow glossary banner

The workflow glossary's opening sentences say: this model is due to be remodelled from the ground up (issue #33, decided by the user on 2026-12-12); the terms describe the code as it is today, not a settled design. Its `_Avoid_` lines record the drift: *Feature* avoids "stream", "workstream"; *Task* avoids "ticket".

## Seeding rules

1. **Sources, in order of authority for "what is in force":** the user's later decision over an earlier one; the newest spec over an older one; for what the product does today, the code. Read the code to confirm a spec decision is still current.
2. **Current only.** A replaced decision is not recorded; the current one's Why names what it replaced when that alternative is easy to re-propose.
3. **Three-part test** for every decision (hard to reverse, surprising without context, a real trade-off). The rest is at most a glossary term, or nothing.
4. **`decided-by: user`** when a committed spec states it (the user decided on 2026-12-12 that every committed spec counts as approved by them, whether or not its text says so) or the user's recorded words state it. **`decided-by: agent`** when the record is inferred from the code or from context with no stated choice.
5. **File date** = the date the decision was made: the spec's date, or the date the user stated it. Inferred records use the date of the code or spec they're inferred from.
6. **Context names the source** (spec file and section, or code path), so a reader can go deeper.
7. **Spec vs. code disagreement:** record nothing for that point; list it for the user (below).
8. **Glossary terms** use the code's words as canonical. Only terms specific to Sennit. One or two sentences, what it is, not what it does.
9. **Not built yet is not a disagreement.** A spec decision that constrains how things are built now is in force even where the code doesn't have the thing yet (for example: everything Claude-specific sits behind one agent-connection layer so other harnesses can come later). Pure roadmap intentions ("an MCP server is likely in part 2", "may become a per-project setting") are not decisions and are not recorded. A disagreement is only the code doing the opposite of a spec.
10. **The user's stated rules** that no spec carries (our workflow is not the product's; the auto / ask / off wording of per-person gates; CLI version tolerance) are cited as "the user, stated on <date>", using the date the statement was made, never a file path (records are public-safe).
11. **CLI version tolerance** is a product decision in `agent-connection`, decided by the user on 2026-12-09: the Agent SDK's type definitions are the protocol contract; patch versions of the CLI are assumed compatible, a minor-version gap is a low risk, a major-version gap needs real testing. The code's runtime minimum (`MIN_CLI_VERSION`, `server/claude/claude-info.ts`) sits beside it.
12. Target size, not a quota: roughly 5 to 15 decisions and 10 to 30 terms per area. Fewer is fine when the test filters them out.

## What the user gets to review

- The PR (one, held, not auto-merged), built area by area so each area is its own commit.
- In the PR description: per area, the list of `decided-by: agent` records, and every spec-vs-code disagreement found, each with the two sources. These are the items that need the user's eye; the rest restates approved specs.
- Disagreements the user settles during review are recorded in the same PR, as one extra commit.
- After merge, the user confirms agent records by changing `decided-by` to `user` (`sme` rule 11), or says what's wrong.

## Left to the builder

- Which terms and decisions make the cut, within the seeding rules.
- Wording, slugs, and the order of terms in each glossary.
- Grouping terms under subheadings within a glossary.
- Whether areas are seeded in sequence or in parallel; the commits stay one per area.
