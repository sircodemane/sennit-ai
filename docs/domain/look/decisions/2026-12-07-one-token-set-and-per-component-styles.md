---
status: active
decided-by: user
summary: Everything is drawn from one shared set of design tokens, with each component's styles scoped to it; global styles are limited to tokens, fonts, a reset and markup Sennit does not control.
terms: Design tokens, Theme, Accent
---

# One token set, with per-component styles

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Approaches, § Goals and § Theme mechanics). The user picked the approach in the brainstorming session of 2026-12-07. The tokens are in `web/src/styles/tokens.css` and the global styles in `web/src/styles/global.css`.

Decision: the design tokens are one shared set that every component draws from, and the theme and accent switch by changing it. Each component's styles are scoped to that component (CSS Modules). Global styles are limited to the tokens, the font faces, a small reset and styles for markup Sennit does not control (rendered Markdown and highlighted code). Not chosen: reorganised plain CSS with global class names, and Tailwind or a component kit.

Why, as the spec gives it: plain global CSS lets areas "quietly override each other, and that risk grows once layouts B and C rearrange the same parts"; a kit "brings their own look that we'd spend effort removing" and is a new toolchain. The goal is tokens and styles that "layouts B and C and the part 2 screens can reuse without rewriting". The cost is changing every `className`, which the redesign did anyway. The spec gives no reason for the user's pick beyond that comparison.
