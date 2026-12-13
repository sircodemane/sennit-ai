---
status: active
decided-by: user
summary: One card component shows every decision in Needs you and in the conversation, and every decision can be answered from either place.
terms: Decision card, Inline decision, Needs you (region), Conversation
---

# One card for every decision

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § The "Needs you" inbox: "One card component for every decision Claude waits on", and § The conversation: a decision "also appears inline as the same card the inbox shows; answering either resolves both"). The part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Gates) has workflow gates share it. The visual redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § The regions, Conversation) adds that nothing is answerable only in the inbox, and marks that "(Claude's call)": the spec author's, approved with the spec. The code is `web/src/components/DecisionCard.tsx`, whose answer state is shared by every copy of a card.

Decision: permission prompts, gate asks, questions and plans all use one card component, which changes what it shows by the decision's kind. The same card appears in Needs you and inline in the conversation, carries every way of answering, and answering either copy closes both.

Why: the specs state the one-component rule, the inline copy and "nothing answerable only in the inbox" without giving a reason. Derived, not stated: the person may be reading the conversation when Claude stops, so an answer should not need a trip to Needs you; and one component means a new kind of decision or a new way of answering is added once, and a restyle cannot leave one place behind; the cost is that every kind has to fit one card.
