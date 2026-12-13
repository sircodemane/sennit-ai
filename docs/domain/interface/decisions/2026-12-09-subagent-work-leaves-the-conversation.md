---
status: active
decided-by: user
summary: The conversation shows one line per subagent and folds back-to-back tool calls into one row, with the detail one click away.
terms: Agent row, Run, Subagent panel, Conversation, Action row
---

# Subagent work leaves the conversation

Context: the subagent panel spec (`docs/superpowers/specs/2026-12-09-subagent-panel-design.md`, § Intent, § Goals and § Design), shaped with the user on 2026-12-09 using mockups. The wording of run summaries is left to the builder. The code is `web/src/timeline.ts` (`foldRuns`), `web/src/subagents.ts` and `web/src/components/AgentRow.tsx`.

Decision: the conversation reads as Claude's replies, decisions and outcomes first. Each subagent is one line, and the main session's back-to-back tool calls fold into one summary row that opens on click. A subagent's own calls, thoughts and replies show in the subagent panel when there is room, and otherwise open in place under the agent's row. Agent rows are never folded into runs, and a run of one stays a normal row.

Why, as the spec gives it: with subagents or long runs of tool calls "the conversation fills up with rows" and what Claude says gets lost, and the user wanted the unused space beside the chat on a wide screen used for subagent work. Derived, not stated: the cost is that the detail is a click away and, on a wide screen, lives beside the conversation rather than in it. The feature screen gets no subagent panel: its agent rows open in place, the user's pick on 2026-12-09.
