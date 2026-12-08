---
title: Remove the ⋯ send menu; Send and Stop cover it
type: qol
status: done
found: 2026-12-07, manual run 2026-12-07b (checks #8 to #11), raised by the user
closed: 2026-12-08, feat: remove the send menu; Send and Stop cover it
---

## Now

The message box has Send, a ⋯ menu and, while a turn runs, Stop (`web/src/components/Composer.tsx:196-204`). The menu (`SendMenu`, `Composer.tsx:47-92`) offers two other ways to send:

- **Interrupt and send** (mode `now`): interrupts the turn, then sends the message (`server/claude/connection.ts:307-310`).
- **Send after this turn** (mode `later`): queues the message as a turn of its own after the current one.

Plain Send (mode `next`) folds the message into the running turn. In the manual run the user sent "test msg 1" and "test msg 2" with Send during a 15-second wait: Sennit queued both and Claude took them up in the same turn. This is the behaviour the user wants by default.

## Why

The user, 2026-12-07: between Stop and how Send works by default, the ⋯ menu is probably redundant, and using it feels clunky.

What each item adds over the defaults:

- Interrupt and send is Stop followed by Send: one click saved, at the cost of opening a menu.
- Send after this turn is the only real difference. It keeps a message from changing the turn that is running, which matters only when Claude must finish its current work before acting on it (for example "now write the commit message" while it is still editing). Folding it in usually gives the same result, because Claude takes it as the next thing to do.

## Want

- No ⋯ menu. The message box has Send, and Stop while a turn runs.
- Enter and Send work as now (mode `next`).
- The manual checks lose the rows that only exist for the menu: #9 Interrupt and send, and #10 Send after this turn. Keep "Cancel a queued message", but have it use plain Send: a message queued with Send can be cancelled from its chip and never runs (checked in manual run 2026-12-07b). Update `docs/manual-checks.md`. FINDINGS rows #9 and #10 stay, as protocol facts.

## Test first

- `web/src/components/Composer.test.tsx`: there is no "More send options" button, while idle or while a turn runs. Replace the test at line 232 (menu: Interrupt and send / Send after this turn) with this one.

## Notes

- **Decided by the user, 2026-12-07: keep the server's `now` and `later` modes and their tests.** The question was: keep the server's `now` and `later` modes (`server/http/routes.ts:35`, `server/sessions/manager.ts:39`) with their tests, unused by the page, or remove them too. Keeping them costs little and keeps the way back open. Removing them makes the server simpler: no `later` queue and no interrupt-before-send path, and their chip states go too.
- If "send after this turn" is missed later, bring it back as a key (for example Alt+Enter) rather than a menu.
