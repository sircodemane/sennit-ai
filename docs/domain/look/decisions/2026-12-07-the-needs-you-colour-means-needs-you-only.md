---
status: active
decided-by: user
summary: The Needs you colour is reserved for what needs the person, and colour is otherwise a signal, never decoration.
terms: Needs you colour, Signal colour, Syntax palette
---

# The Needs you colour means needs you and nothing else

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § The look, Principles 3, and § Colour, last paragraph on highlighting). The user agreed it in the brainstorming session of 2026-12-07. The tokens are in `web/src/styles/tokens.css`.

Decision: the pink-red is used only for what is waiting on the person (badges, dots, the bar on an open card, Denied). The accent marks the main action, the selected session and chosen options. Nothing is coloured for decoration. Highlighted code does not borrow the Needs you colour either; at the time of the spec, code keywords did, and that was changed.

Why, as the spec gives it: "Colour is a signal" and "Nothing is coloured for decoration." The spec gives the reason for the code rule only as the fact that keywords "borrow the 'needs you' red". Derived, not stated: a colour that appears in many places stops marking the one place that needs action, so reserving it keeps the signal readable at a glance. The cost is that error and warning states cannot reuse the strongest colour freely.
