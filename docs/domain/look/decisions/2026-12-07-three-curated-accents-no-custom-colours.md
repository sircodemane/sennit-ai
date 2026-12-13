---
status: active
decided-by: user
summary: A person picks one of three curated accents (Lagoon by default, Iris, Marigold); custom colours are out of scope.
terms: Accent, Theme
---

# Three curated accents, no custom colours

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Goals and § Non-goals). The user agreed it in the brainstorming session of 2026-12-07. The accents and their per-theme values are in `web/src/styles/tokens.css`.

Decision: the accent is a setting with three values, Lagoon (the default), Iris and Marigold. Each is defined for both themes. Sennit offers no free colour picker.

Why: the spec lists "custom colours beyond the three curated accents" as a non-goal and gives no reason. Derived, not stated: each accent has its own contrast-checked values for the light and dark themes (the focus ring even needs a darker form for Marigold in light), so an arbitrary colour could not be guaranteed to pass. The cost is that a person cannot match Sennit to their own colour.
