---
title: A sidebar row opens only when you click its title, not the rest of the row
type: qol
status: done
found: 2026-12-10, the user keeps clicking between the title and the status line and nothing happens
closed: 2026-12-11, the title button stretches over the whole row (::after cover); the menu, its actions and the error sit above it
---

## Now

In the sidebar, a session or feature row opens only from its title. Clicking the gap between the title and the status line, the status line itself, the status dot or the row's padding does nothing. The whole row lights up on hover (`.row:hover`, `web/src/components/SessionRow.module.css:9`), so it looks clickable everywhere.

## Why

- Sessions: the title is the only element that calls `selectSession` (`web/src/components/SessionRow.tsx:51-53`). The status dot, badge and status line (`:59`) are plain elements in the same grid (`SessionRow.module.css:1-8`), with gaps and padding between them.
- Features: `web/src/components/feature/FeatureRow.tsx` uses the same styles, and only its title calls `showFeature` (`:16`).

## Want

- Clicking anywhere in a row's main area (dot, title, badge, status line, padding, gaps) opens that session or feature, the same as clicking its title.
- These keep doing only what they do now, and never also open the row:
  - the ⋯ menu button (`SessionRow.tsx:56-58`);
  - the Rename and Delete buttons and the delete confirmation it opens (`:60-72`);
  - the rename box (`:47-49`): clicking or selecting text in it doesn't open the row;
  - the row's error line (`:73`), if it gets a dismiss button.
- Keyboard and screen readers stay as now: one focusable control per row that opens it, with the session's title as its name, and a separate menu button. Don't make the `<li>` itself a click target with no role.

## Test first

In `web/src/components/StreamList.test.tsx`, which already covers session rows (there is no `SessionRow.test.tsx`):

- Clicking the status line opens the session (`selectSession` called with its id).
- Clicking ⋯ opens the menu and does not open the session; clicking Rename or Delete in that menu doesn't either.

The same first test for features, in `web/src/components/feature/FeatureRow.test.tsx`.

## Notes

Proposed by Claude: the "stretched button" pattern. Keep the title `<button>` as the only control that opens the row, and give it a `::after` that covers the whole row (the row gets `position: relative`). Put the ⋯ button, the menu's actions, the rename box and the error above that layer (`position: relative; z-index: 1`), so their clicks never reach the title button. This keeps one accessible control per row and needs no click-target checks in JavaScript. Watch for: the menu actions make the row taller, so they must sit above the cover too; and the cover must not block selecting the title's text, if that matters.
