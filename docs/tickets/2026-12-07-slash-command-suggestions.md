---
title: Suggest slash commands while typing "/" in the message box
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/2
found: 2026-12-07, raised by the user
---

## Now

Some slash commands work when sent from Sennit (the user found `/usage` and skill commands work), but you have to know their names. Nothing suggests them.

## Want

Typing `/` at the start of a message opens a list of the commands that work in Sennit, narrowed as you type, like the tool picker in Settings (the user, 2026-12-07).

Proposed by Claude:

- Each entry shows the name, its argument hint if any, and its description.
- Up and Down move through the list, Enter or Tab puts the command in the box (followed by a space, ready for arguments), Escape closes the list. While the list is open these keys belong to it, not to sending or to message history (`2026-12-07-message-history.md`).
- Matching on any part of the name, so `debug` finds `superpowers:systematic-debugging`, with names that start with the typed text listed first.
- The list only opens for a `/` at the very start of the message.

## Why

The CLI already says which commands exist:

- The `initialize` reply has `commands`: `{ name, description, argumentHint, builtin? }` for every command, skills included (124 in session 2634b563 on 2.1.337). Sennit reads this reply but keeps only `models` and `account` (`server/claude/connection.ts:268-272`).
- `system/init` has `terminal_slash_commands`, the ones that only work in the terminal (`doctor`, `send-to-project`, `color`, `focus`, `reload-plugins` there). Leave these out.

The Settings tool picker is an HTML `<datalist>` (`web/src/components/SettingsPage.tsx:139-143`), which works only on single-line inputs, not on the message box's `<textarea>`; this needs a small popup of its own.

## Notes

- The list depends on the project (its own skills and `.claude/commands`) and on installed plugins, so keep it per session, from that session's latest `initialize` reply. A sleeping session has no Claude process; use the list it had last (kept with the session, in memory or its log) rather than nothing.
- Some commands run in `-p` mode but change state Sennit doesn't follow: `/model` and `/effort` would make the session header wrong (`2026-12-07-show-effort-level.md`), `/clear` resets the conversation (a `conversation_reset` frame appeared in session 2634b563), and `/config`, `/mcp`, `/agents` are interactive in the terminal. Check each built-in in a spike, then hide the ones that don't work, and give the ones that change state a ticket of their own.
- Sending stays as now: the command is sent as the message text, as a typed `/usage` already is.

## Test first

- Server: a fake Claude's `initialize` reply with `commands`, plus a `system/init` with `terminal_slash_commands`, gives the session a command list without the terminal-only ones.
- In `web/src/components/Composer.test.tsx`: typing `/` opens the list; `/deb` narrows it to the matching commands; Down then Enter fills the box with `/<name> `; Escape closes it; a `/` after other text opens nothing.
