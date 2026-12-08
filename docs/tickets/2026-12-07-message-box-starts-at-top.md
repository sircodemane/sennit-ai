---
title: The message box sits at the top of an empty or loading session
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, b5c8a5d
---

## What happens

Create a session with no initial prompt: the message box is drawn at the top of the conversation, right under "No messages yet.". After the first message it moves to its normal place at the bottom of the window. The same should happen briefly when opening any session: while its history loads, the box sits under "Loading…", then drops to the bottom.

## Why

The conversation is a flex column: header, content, then the message box, passed in as `children` (`web/src/components/Conversation.tsx:111-131`, `web/src/components/App.tsx:37-38`). Only `.conversation-body` grows to fill the space (`flex: 1`, `web/src/styles.css:296-302`), and only the timeline and the error state are wrapped in it. The "Loading…" and "No messages yet." paragraphs (`Conversation.tsx:126`, `:128`) don't grow, so the box sits right below them.

## Want

The message box is always at the bottom of the conversation, whatever is above it: empty, loading, error or messages. Nothing jumps when the first message arrives or the history finishes loading.

## Test first

jsdom doesn't do layout, so test the structure: in the empty and loading states, the placeholder text is inside the growing `.conversation-body` element. Check by eye too: a new session with no prompt, and opening a long session.

## Notes

Likely fix: wrap the loading and empty states in `.conversation-body`, like the error state already is. An alternative is `margin-top: auto` on `.composer`, which keeps it at the bottom whatever comes before it.
