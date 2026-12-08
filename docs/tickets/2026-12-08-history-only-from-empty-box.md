---
title: Up and Down recall history only from an empty message box
type: qol
status: done
found: 2026-12-08, raised by the user after using message history
closed: 2026-12-08, fix: Up and Down recall history only from an empty message box
---

## What happens

Up recalls the previous message whenever the cursor is on the box's first line, and Down goes forward on the last line (`web/src/components/Composer.tsx:152-169`). So in a one-line message, Up can never move the cursor to the start of the line: it replaces the text with a sent message. A long paragraph that wraps without a newline counts as one line, so Up and Down can't move between its wrapped rows either. Editing inside a message loses its arrow keys.

## Why

The rule from `2026-12-07-message-history.md` decides by where the cursor is (`\n` before or after it), not by whether you are browsing history.

## Want

The user, 2026-12-08:

- When the box is empty, Up starts history browsing. While browsing, Up and Down keep moving through the history, even though the box now holds a recalled message.
- Any key other than Up or Down ends browsing. From then on Up and Down move the cursor as normal, until the box is empty again.
- When the box isn't empty (and you aren't browsing), Up and Down never touch history.

Proposed by Claude:

- Down past the newest message empties the box and stays in browsing, so Up goes straight back. Since browsing only starts from an empty box, there's no draft to keep aside: the `stash` goes.
- Modifier keys pressed alone (Shift, Ctrl, Alt, Meta) don't end browsing; a mouse click in the box does, since it moves the cursor for editing.
- A recalled message is still a starting point: ending browsing and editing it leaves the history unchanged; sending it adds a new entry (as now).
- Once the box is empty again, by deleting or by sending, the next Up starts browsing from the newest message.
- Still no effect during an IME composition.

## Test first

In `web/src/components/Composer.test.tsx`: with two sent messages, Up in an empty box shows the newest, Up again the older, Down the newest again; then Left (or typing a letter) followed by Up leaves the text unchanged (the cursor moved instead); clearing the box and pressing Up recalls again. In a box with typed text, Up and Down never change the text.

## Notes

- Replaces the first-line/last-line rule in `2026-12-07-message-history.md` (done); that ticket's other rules stand.
- jsdom doesn't move a textarea's cursor on arrow keys, so the "cursor moved instead" case is checked by the text staying the same and the key not being prevented; check the real cursor movement by hand or in the browser harness.
