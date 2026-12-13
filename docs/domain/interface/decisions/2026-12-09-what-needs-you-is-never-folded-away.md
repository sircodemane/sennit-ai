---
status: active
decided-by: user
summary: A decision card or a failed call is never folded away or left only in the subagent panel, and a card a subagent raised names which subagent.
terms: Decision card, Run, Agent row, Subagent panel
---

# What needs you is never folded away

Context: the subagent panel spec (`docs/superpowers/specs/2026-12-09-subagent-panel-design.md`, § Goals, § Anti-goals, § Folding runs of main-session calls and § Things that must stay visible). How the card learns its subagent was the user's pick on 2026-12-09. The code is `web/src/timeline.ts` (the agent label on a decision) and `web/src/components/DecisionCard.tsx`.

Decision: approval and question cards stay at the top level of the conversation, never nested under a subagent and never only in the panel. A card a subagent raised says which one. A failed call ends a run and shows as its own row, and a subagent that failed shows "failed" on its row and its panel entry.

Why, as the spec gives it: "anything that needs you stays visible", and an approval card raised inside a subagent ending up only in the panel is an anti-goal. The label comes from the asking call's own id, passed along with the decision, rather than guessing from the tool name or input. Derived, not stated: the cost is that a decision or failure breaks up a run, so a stretch with failures folds into several rows.
