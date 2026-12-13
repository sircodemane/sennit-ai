---
status: active
decided-by: user
summary: Every status also has a shape or words, and every text and background pair must reach the WCAG AA contrast level in both themes and all accents.
terms: Status dot, Contrast pair, Accent
---

# Colour never carries meaning alone

Context: the visual-redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Anti-goals and § Colour, the contrast paragraphs). The user agreed it in the brainstorming session of 2026-12-07. The spec records the check it ran (204 pairs, 35 failures, values adjusted) and the values are in `web/src/styles/tokens.css`.

Decision: no status is shown by colour alone, so a session's Status dot (defined in sessions) differs in shape or fill: filled, ringed, dashed or small, and results say words such as Allowed or Denied. Every text and background pair must reach WCAG AA (4.5:1 for normal text, 3:1 for large text, dots and icons), checked in both themes and all three accents. A value that fails is adjusted, keeping its role and feel.

Why: the spec states the rule ("Colour as the only carrier of meaning" is an anti-goal; every pair "must reach WCAG AA") and gives no further reason. Derived, not stated: a person who cannot tell two colours apart, or sees a dim screen, still reads the state. The trade-off is that the first values of a few tokens had to be darkened or lightened, which moved the look slightly.
