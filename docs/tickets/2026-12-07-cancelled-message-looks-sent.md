---
title: A cancelled message looks like a sent one
type: qol
status: done
found: 2026-12-07, raised by the user during the manual checks
closed: 2026-12-07, 6f182e4
---

## Now

Cancel a queued message's chip and it never reaches Claude, but it stays in the conversation with no sign it was cancelled. The server records `user.queue` = `cancelled` (`server/sessions/manager.ts:204`, `:296`, `:420`, and from the CLI through `server/claude/translate.ts:38`); `Item.tsx` ignores it.

## Want

A cancelled message is visibly marked as cancelled (for example struck through or dimmed, with "cancelled").

## Notes

- Catch: the CLI also sends `cancelled` for a message whose turn already ran and was then ended by an interrupt or a `now` message. In session 2634b563, "do a 60 second timeout" ran in full and then got `cancelled` at 16:02:57. Showing every `cancelled` as "never sent" would be wrong for that one. Only a message that never reached `started` was really not sent.
- Same cause as `2026-12-07-queued-messages-not-distinct.md`, so fix them together.
