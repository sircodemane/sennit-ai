---
title: Queued messages could be more distinct
type: qol
status: done
found: 2026-12-07, raised by the user during the manual checks
closed: 2026-12-07, 48380eb
---

## Now

A queued message is drawn in the conversation the same as a sent one; `Item.tsx` ignores the `queue` state (`queued` / `started` / `done` / `cancelled`) that `timeline.ts` tracks. The only sign it is waiting is a small chip above the composer (`QueuedChips` in `Composer.tsx`, `.chip` in `styles.css`), which shows the first line and a × to cancel.

## Want

You can tell at a glance which messages are still waiting. Showing which send mode was used is not needed.

## Notes

- Exact look to be decided; options include dimming or labelling the queued message in the conversation until it starts, and a clearer chip.
- Same cause as `2026-12-07-cancelled-message-looks-sent.md`, so fix them together.
