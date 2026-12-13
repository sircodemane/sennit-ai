---
status: active
decided-by: user
summary: The fonts are bundled with Sennit and nothing is loaded from the internet at runtime.
terms: Typography
---

# Fonts ship with Sennit

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Anti-goals, § Constraints and § Type). The user agreed the offline rule in the brainstorming session of 2026-12-07; that rule is what this record decides. Which packages to bundle the two fonts from (both OFL-licensed) was the spec author's call, approved with the spec. The font imports are in `web/src/styles/global.css`.

Decision: Hanken Grotesk and JetBrains Mono are bundled, and Sennit loads no font, or anything else, from the internet when it runs. The reference mockups load fonts from Google for convenience; the app itself must not.

Why, as the spec gives it: "Sennit is a local app and must work offline", and "the fonts are bundled, so the look is the same on Windows, macOS and Linux." Derived, not stated: the cost is a larger install in exchange for a first paint that never waits on a network.
