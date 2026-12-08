---
title: Each session should keep its scroll position
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, branch feat/keep-scroll-position
---

## What happens

Scroll up in a session, then switch to another session or open Settings, and come back: the conversation is at the latest message again, not where you left it.

## Why

The position lives only in the timeline component, which is thrown away:

- Switching sessions remounts it (`<Timeline key={id}>`, `web/src/components/Conversation.tsx:129`), and its stick-to-bottom flag starts true (`Conversation.tsx:35`), so the layout effect scrolls to the bottom (`Conversation.tsx:51-54`).
- Opening Settings removes the conversation from the page altogether (`web/src/components/App.tsx:35-43`).

## Want

Each session keeps its own scroll position while Sennit's page is open: switching sessions, or opening and closing Settings, brings you back where you were.

- If you were at the bottom, you come back following the latest, including anything that arrived while you were away (proposed by Claude; the user asked only for the position to be kept).
- If you had scrolled up, you come back to the same place, with "Jump to latest" showing.
- Kept in memory only. It does not need to survive restarting Sennit (the user, 2026-12-07); a page reload may lose it too.

## Notes

- The list is virtualised (`@tanstack/react-virtual`, rows estimated at 48 px until measured), so a saved raw `scrollTop` lands in the wrong place when heights differ. Save an anchor instead: the key of the first visible item (`itemKey`, `Conversation.tsx:28`) and the offset into it, plus whether you were stuck to the bottom. Restore with `scrollToIndex` and the offset. The virtualizer's `initialOffset` and `initialMeasurementsCache` options are worth a look.
- Where to keep it: a map from session id to anchor outside the component (the store, or a module-level map), saved on scroll or on unmount. Drop a session's entry when the session is removed (`session.removed`, `web/src/store.ts:65`).
- A session's first open, with nothing saved, behaves as now: at the bottom.

## Test first

In `web/src/components/Conversation.test.tsx`: scroll a long session up, switch to another session and back, and the first visible item is the same one. Then the same through Settings. A session that was at the bottom, with a new message arriving while away, comes back at the new last item. jsdom doesn't lay out, so these may need fixed row sizes or a stubbed `scrollTop`/`scrollHeight`; if that proves too brittle, a manual check instead.

## Done

`web/src/scrollPlace.ts` keeps each session's place in memory: whether it was following the latest, else the first row showing (`anchorAt`) and the offset into it, plus the virtualizer's measured sizes (`takeSnapshot`, restored with `initialMeasurementsCache`). On return, the timeline scrolls that row back to the same place. A removed session's entry is dropped. jsdom tests cover the state (scrolled up comes back with Jump to latest; at the bottom comes back following). A headless Edge run covers the position, with 150 rows of uneven height: the same row was at the top after switching sessions and after Settings, and the same rows were rendered 100 ms after returning.
