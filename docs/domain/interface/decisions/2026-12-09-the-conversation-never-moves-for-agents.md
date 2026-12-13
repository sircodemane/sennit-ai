---
status: active
decided-by: user
summary: The conversation's column depends only on the window's width; the subagent panel's room is always reserved on wide screens and lists never reorder or resize.
terms: Subagent panel, Agent row, Conversation, Panel mode
---

# The conversation never moves for agents

Context: the subagent panel spec (`docs/superpowers/specs/2026-12-09-subagent-panel-design.md`, § Goals "No jumping", § Approaches considered, § Design and § Stability rules), shaped with the user on 2026-12-09. The user's words there: "careful about too much DOM shuffling when agents are spawning and despawning". Where the spec says the panel shows nothing before any subagent exists, it marks that "my call": the spec author's, approved with the spec. The code is `web/src/components/Conversation.tsx` and `web/src/components/SubagentPanel.tsx`.

Decision: on wide windows the panel's track beside the conversation is always reserved, and empty until a subagent exists, so the column does not move when the first agent starts or the last one ends. Agent rows are one fixed-height line in every state, with clipped text. The panel's list only grows at the bottom, in the order agents started; entries are never reordered or removed, and a finished agent dims where it is. Once the person picks an agent, the panel stays on it. The person's Clear on finished agents is the only way an entry leaves.

Why, as the spec gives it: moving the column, moving an entry because another changed, and resizing rows were the user's main worry, listed as anti-goals. The alternatives were to lay the panel over the empty space (it would cover the scrollbar and the scroll area's edge) and to add an app-level column between the chat and Needs you (it changes the shell for every screen to serve one); the user picked the reserved track and liked the chat sitting a little to the left. Derived, not stated: the cost is that the track's room is spent even when no subagent exists.
