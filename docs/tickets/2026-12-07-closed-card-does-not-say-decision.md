---
title: A closed card doesn't say what you decided
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, 0f8f01e
---

## Now

After Allow or Deny, the card's place in the conversation reads only "Answered or withdrawn" (`web/src/components/DecisionCard.tsx:286`).

## Want

The entry says whether the call was allowed or denied (or withdrawn) and names the tool. Click to expand for details, such as the tool's arguments and the denial note.

## Why

Needs server work too: `decision.closed` records only `how: 'answered' | 'withdrawn'` (`shared/types.ts:24`, sent at `server/claude/connection.ts:326`), so neither allow/deny nor the note is kept. The tool name and arguments are already in the `decision.open` event; `timeline.ts` keeps only its id.

## Notes

Also decide: what question cards show when closed (the chosen answers would fit). Sessions logged before the change have no outcome, so they need a neutral fallback.
