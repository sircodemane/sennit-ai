---
status: active
decided-by: user
summary: The inbox holds only decisions waiting for an answer, oldest first, without a time limit; a finished turn is the done (unread) dot, not an inbox item.
terms: Inbox, Needs you, Decision, Done (unread), Withdrawn decision
---

# The inbox holds only what waits for an answer

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § The "Needs you" inbox, and "Decisions by the user (this round)"). The code is `server/sessions/inbox.ts`.

Decision: the inbox lists open decisions from all sessions, oldest first. A decision leaves it when answered or when Claude withdraws it, and the first answer wins when several tabs are open. "Turn finished" is not an inbox item: it shows only as the done (unread) dot.

Why: a list that also held finished turns would mix things to answer with things to read, and the count of what needs the person would stop meaning that. The cost is that a finished turn is easier to miss than a card. That a decision waits indefinitely is recorded in agent-connection.
