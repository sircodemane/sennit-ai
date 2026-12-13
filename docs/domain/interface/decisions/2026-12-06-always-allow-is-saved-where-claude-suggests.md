---
status: active
decided-by: user
summary: A permission card's "always allow" button sends Claude's own suggestion back unchanged and names where it will be saved.
terms: Decision card, Decision
---

# "Always allow" is saved where Claude suggests

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Decisions by the user (this round), and § The "Needs you" inbox, permission prompt row). The user decided it. The code is `web/src/components/DecisionCard.tsx` (the always-allow button and its label).

Decision: when Claude offers a rule to allow always, the permission card shows an "Always allow" button that behaves as in the terminal. The suggestion goes back to Claude unchanged, so it is saved where Claude proposes, and the button names that place, for example "Always allow `npm test` here (saved to `.claude/settings.local.json`)".

Why, as the spec gives it: it "behaves as in the terminal", and this is "the person's explicit choice, not Sennit loosening their setup". The spec lists a gate ask's answers as allow once and deny only. Derived, not stated: the spec gives no reason for naming the place; it lets the person see what the click will save before making it.
