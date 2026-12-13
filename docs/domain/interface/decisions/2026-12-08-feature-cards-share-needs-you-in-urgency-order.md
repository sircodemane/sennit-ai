---
status: active
decided-by: user
summary: Needs you also holds one card per feature waiting on the person, ahead of decisions and in a fixed urgency order; review cards only open the work, the others are answered in the card.
terms: Needs you (region), Feature card, Decision card, Inbox
---

# Feature cards share Needs you in urgency order

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Inbox), the clone-per-feature spec (`docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`, § The gate, "The inbox", marked as the spec author's call, approved with the spec) and the connected workstreams spec (`docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, § UI, Inbox cards, settled in a mockup round with the user on 2026-12-10). The code is `web/src/components/Inbox.tsx` and `web/src/featureLabels.ts` (`featureCards`). This is newer than the sessions area's wording that the inbox lists decisions: the region also holds feature cards.

Decision: a feature waiting on the person puts a card in Needs you, above the decision cards. A feature shows one card for its own state, plus one for each question it asks. Cards are ordered by urgency and then oldest first: needs you, plan review and task review first, then questions, then a task ready to start, then a push last. Plan review and task review cards only open the task list or the diff. The others carry what is needed to decide and are answered in the card, with Open beside them.

Why, as the specs give it: review cards "need the task list or the diff in view", so they stay open-only; a push card is lowest priority so that anything needing a decision comes first, and one card per feature is "replaced rather than stacked". The specs give no reason for keeping these cards in Needs you rather than in a place of their own. Derived, not stated: it keeps one place, and one count in the tab title, for everything waiting on the person.
