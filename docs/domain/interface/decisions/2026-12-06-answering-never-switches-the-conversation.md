---
status: active
decided-by: user
summary: Answering a card in Needs you never changes the session on screen; only the card's link does.
terms: Needs you (region), Decision card, Conversation
---

# Answering never switches the conversation

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § The "Needs you" inbox: "Answering never switches the middle pane") and the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Inbox: "Answering never switches the middle pane, as today; the card's link does").

Decision: each card in Needs you is labelled with its project and session and has a link that opens that session. Answering the card leaves the conversation on screen as it was; only the link moves it.

Why: the specs state the rule without giving a reason. Derived, not stated: the point of Needs you is to answer decisions across many sessions without leaving the one being read, which a switch on every answer would undo; the cost is that the person answers without seeing the session's conversation unless they follow the link.
