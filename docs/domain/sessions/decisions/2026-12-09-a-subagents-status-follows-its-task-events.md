---
status: active
decided-by: user
summary: A subagent's status comes from its task events over its tool result, and an agent with no result and no final status is stopped once its turn or the session ends.
terms: Subagent, Subagent status
---

# A subagent's status follows its task events

Context: the subagent panel spec (`docs/superpowers/specs/2026-12-09-subagent-panel-design.md`, § What counts as a subagent), whose rules were settled after the builder check. The code is in `web/src/timeline.ts` (the stopped-agent passes).

Decision: a subagent is running, done, failed or stopped. When task events exist for the agent, they win over its tool result. An agent with no result and no final task status counts as stopped once its turn ends or the session exits, except an agent with live task events, which runs across turns and ends only on a final task status or when the session exits.

Why: a background agent (`run_in_background`) gets its tool result at once while it keeps working, so the result alone would show it done too early. Without the stopped rule an interrupted agent would show a live dot for ever. The rule has to be this explicit because the CLI never says an agent was dropped.
