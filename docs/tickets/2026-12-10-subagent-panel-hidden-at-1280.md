---
title: The subagent panel never shows on a 1280px-wide window
type: bug
status: done
found: 2026-12-10, in the browser check for the background task tray
closed: 2026-12-10, built as a Sennit feature on sennit/sennit-bugs (3784593..37e52b8)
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

## Resolution

Built option "the panel takes Needs you's place". From 1100px to 1579px of window width,
opening an agent (a chat row or the tray's ›) shows the panel beside the chat. Needs you
shrinks to a 32px tab, "Needs you, N waiting", which closes the panel when clicked. Needs you
stays mounted while hidden. At 1580px and wider, and below 1100px, nothing changed.

Browser check, 2026-12-10. This was a build (`npm run build`) served by `createSennit` with a
temporary home and the test suite's fake Claude. The scenario had two finished agents, one
background agent and two open permission requests. Driven in headless Firefox 159 with
puppeteer-core; 26 of 26 checks passed:

- ~1280px:
  - Closed: columns 264/700/316.
  - A chat row opens the panel: columns 264/984/32, chat 684px, panel 300px. The tab is 32px
    wide, named "Needs you, 2 waiting", in --need.
  - Focus stays on the row, and the panel shows that agent's work.
  - × closes it and focus returns to the row. A note half-typed in Needs you survived.
  - The tray's › opens the panel with that agent selected.
  - Esc on a panel entry closes it and returns focus to the tray's ›.
  - Clicking the tab closes it, and so does Esc on the tab.
  - Esc in the message box left the panel open, and the turn was interrupted: the fake Claude
    only moved on after receiving the interrupt.
  - Once every agent had finished, Clear closed the panel and Needs you came back.
- Resizing with the panel open:
  - 1280→1600: no tab, Needs you shown, the wide panel shown.
  - Back to 1280: the panel stayed closed.
  - 1280→1000: closed, no tab.
- ≥1580px (1600): unchanged. Columns 264/1020/316, chat 720px, panel 300px. A row selects in
  the side panel; there is no × and no tab.
- ~1000px: unchanged. Columns 264/420/316, no panel; a row expands inline.
- <860px (800): unchanged. The stacked layout (180px plus the rest) with Needs you below; a
  row toggles inline and there is no tab.
