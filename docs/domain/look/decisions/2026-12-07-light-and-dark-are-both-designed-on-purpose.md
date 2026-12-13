---
status: active
decided-by: user
summary: Light and dark themes are each designed on purpose, never one flipped into the other, and a person picks System, Light or Dark.
terms: Theme, Design tokens
---

# Light and dark are both designed on purpose

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Intent, § Goals, § Anti-goals). The user agreed it in the brainstorming session of 2026-12-07. The values live in `web/src/styles/tokens.css`.

Decision: both themes are first-class. Each has its own colour values, chosen to feel right in that mode, and a person picks System, Light or Dark in Settings. A dark mode that is the light mode flipped, or a light mode added as an afterthought, is not acceptable.

Why, as the spec gives it: "Colleagues will use Sennit too, and they have strong opinions on light versus dark mode. Both modes must be first-class." The anti-goals name both failures. Derived, not stated: designing each mode separately costs a second set of values to keep passing the contrast check, which is the trade-off against flipping one set.
