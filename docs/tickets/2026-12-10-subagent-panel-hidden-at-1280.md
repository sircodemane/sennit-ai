---
title: The subagent panel never shows on a 1280px-wide window
type: bug
status: open
found: 2026-12-10, in the browser check for the background task tray
---

## Now

The panel appears only when the session view is at least `WIDE_MIN_PX` (1000px, `web/src/useWide.ts`) wide. At 1280px the session view is about 700px, because it shares the window with the session rail and the "Needs you" column. In practice the panel first shows at about 1700px.

## Why it matters

On a typical laptop window, the panel is never visible. The tray's agent › then falls back to scrolling the chat. That fallback now works for rows that are off-screen, but you can't see what the agent did beside the chat.

## Notes

Options to weigh:
- Lower the threshold.
- Collapse the "Needs you" column when it's empty.
- Let the panel overlay the chat.

UI change: check it in a browser.
