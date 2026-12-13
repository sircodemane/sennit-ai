---
status: active
decided-by: agent
summary: On middle-width windows the subagent panel takes Needs you's place, which shrinks to a tab that never swaps itself back; wider windows keep both, narrower ones open agents in place.
terms: Panel mode, Needs you tab, Subagent panel, Needs you (region)
---

# The subagent panel takes Needs you's place at middle widths

Context: inferred from the ticket `docs/tickets/2026-12-10-subagent-panel-hidden-at-1280.md` (its Resolution) and the code (`web/src/useWide.ts`, `web/src/components/App.tsx`, `web/src/components/NeedsYouTab.tsx`). The subagent panel spec (`docs/superpowers/specs/2026-12-09-subagent-panel-design.md`) only has a wide and a narrow mode, so no spec states this choice; it was built as a Sennit feature on 2026-12-10.

Decision: from 1100px to 1579px of window width, opening an agent shows the subagent panel beside the chat in the place Needs you had. Needs you shrinks to a narrow tab showing the count, and stays mounted so a half-typed answer survives. A decision arriving raises the tab's count and colour but never brings Needs you back by itself; clicking the tab does. At 1580px and wider both show, and below 1100px the agent opens in place. Resizing out of the middle range closes the panel.

Why, from the ticket: at about 1280px the panel never appeared, because the conversation shares the window with the session list and Needs you, and it first showed at about 1700px. The options weighed were lowering the threshold, collapsing Needs you when empty, and letting the panel overlay the chat. Derived, not stated: the choice trades Needs you's visibility while an agent is open for a panel that fits a laptop window, and keeps the answer to "is anything waiting" in the tab's count.
