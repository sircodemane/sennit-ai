---
title: Subagent work and long runs of tool calls flood the conversation
type: qol
status: closed
found: 2026-12-08, raised by the user while watching part 2 plan 1 being built
---

## Now

- A subagent's tool calls, thoughts and replies show nested under its `Agent` call, and the nesting is always expanded (`web/src/components/ActionRow.tsx:91-97`). A subagent that makes 40 calls adds 40 rows to the main conversation.
- The main session's own tool calls show one row each. A stretch of reads and searches between two replies becomes a long list.
- With several subagents at once, the conversation is mostly their rows, and what Claude says to you is hard to find.

## Why

Nesting comes from `parentToolUseId`: `buildTimeline` puts each item under its parent action (`web/src/timeline.ts:82`, `:95`). Nothing folds a finished group or a run of calls, so everything stays at full length.

## Want

The conversation reads as Claude's replies, decisions and outcomes first; the detail of how it got there is one click away, not in the way.

Ideas to choose from when this is picked up (none decided):

- **Fold a subagent's work.** An `Agent` row shows its description, a live one-line "now doing" while it runs, a count ("23 tool calls"), and its result; the calls inside open on click. Possibly open while running, folded once done.
- **Fold runs of tool calls.** Back-to-back calls with no reply between them collapse into one row ("Read 6 files, searched 3 times"), expandable. Like the folding of back-to-back thoughts in `2026-12-07-show-thinking-inline.md`.
- **Show subagent work somewhere else.** A side panel or its own view per subagent, leaving only the `Agent` row in the main conversation.

## Notes

- Keep anything that needs you visible: a decision card raised inside a subagent must not be folded away. Failed calls should probably stay visible too.
- The activity line already ignores subagent calls (`web/src/activity.ts:27`); a folded subagent row could reuse that kind of "now doing" summary for its own calls.
- Ties in with part 2's workflow view, where roles run as subagents or sessions: decide there how much of a role's work shows in the feature view.
- UI change: check it in a browser, not only jsdom.

## Done

2026-12-09, on branch `qol-browse-and-subagent-panel` (design `docs/superpowers/specs/2026-12-09-subagent-panel-design.md`). Back-to-back tool calls fold into one summary row (`foldRuns`, `RunRow`); a failed call stays its own row. Each subagent is one fixed-height line (`AgentRow`). On wide screens the session view reserves a 300px track for a Subagents panel (`SubagentPanel`) that lists every agent in start order and shows the selected one's work; the chat column widens to 760px. Below 1000px of session view, and always on the feature screen, agent rows open in place. A decision raised inside a subagent stays a top-level card and says which agent asked (`Decision.toolUseId`). Checked in headless Edge at 1920, 1600, 1580/1579 (the cutoff) and 1366; the starting numbers held. The check found agent call counts and the "now:" line ignoring calls folded into runs; fixed in `agentInfo`.
