---
title: Cycle through the session's sent messages with Up and Down
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, branch feat/message-history
---

## Now

The message box handles only Enter (send) and Shift+Enter (new line) (`web/src/components/Composer.tsx:186-190`); Up and Down only move the cursor. To resend or tweak an earlier message you have to retype or copy it.

## Want

Up and Down cycle through the messages you sent in this session, as in a terminal or Claude Code. This session only, not other sessions or projects (the user, 2026-12-07).

Proposed by Claude:

- Up recalls the previous message when the cursor is on the first line of the box; Down goes forward when it is on the last line. Anywhere else they move the cursor as now, so multi-line messages stay editable.
- Going past the newest message brings back what you had typed before you started (the draft is stashed on the first Up).
- A recalled message is a starting point: editing it doesn't change the history, and sending it adds it as a new entry. Moving on to another entry with Up or Down drops the edit (simpler than keeping edits per entry, as some shells do).
- Every message you sent counts, whatever the send mode, including ones you cancelled before they ran (resending one of those is a likely use). Two identical messages in a row appear once.
- No effect while an IME composition is in progress (the same guard as Enter).

## Why

The history is already there: every sent message is in the session's log as a `user.message` event (`text`, `mode`; `shared/types.ts:15`), loaded by `useSessionEvents`, so it survives restarts with no new storage. Per-session composer state already lives outside the component (`Composer.tsx:12-25`), which is where the history position and the stashed draft can go, so switching sessions mid-recall keeps them.

## Notes

- Replaced on 2026-12-08 by `2026-12-08-history-only-from-empty-box.md`: history browsing now starts only from an empty box and ends on any other key, instead of the first-line/last-line rule and the stashed draft below.

- Messages sent from Claude Code itself before the session was opened in Sennit (a resumed session) aren't in Sennit's log, so they aren't in the history.
- Cursor position after recall: at the end of the recalled text, as in Claude Code.

## Test first

- A pure helper (for example `sentMessages(events): string[]`, oldest first, consecutive duplicates dropped) with its own tests.
- In `web/src/components/Composer.test.tsx`: with two sent messages, Up fills the box with the second, Up again with the first, Down twice returns to the stashed draft; Up with the cursor below the first line of a multi-line draft only moves the cursor; editing a recalled message, then pressing Up and Down, shows the original entry again, not the edit.

## Done

Built as proposed above. `sentMessages` (`web/src/history.ts`) lists the session's `user.message` texts, oldest first, with a repeated id counted once and consecutive duplicates dropped. The composer keeps `recall` (the entry shown) and `stash` (the draft) in its per-session state, so switching sessions mid-recall keeps the place. Sending resets both. Checked in headless Edge with real key events. The proposals above that came from Claude, not the user, are worth a look in use.
