---
title: New session and Add project should look like buttons, as in the mockup
type: qol
status: done
found: 2026-12-07, manual run 2026-12-07b (visual redesign), raised by the user
closed: 2026-12-08, feat: outlined sidebar buttons; rename and delete projects
---

## Now

In the session list, "New session" (under each project, `web/src/components/ProjectGroup.tsx:27`) and "Add project" (at the bottom, `web/src/components/AddProject.tsx:15`) are `<Button variant="plain">`: no background, no border, text in `muted` (`web/src/ui/Button.module.css`, `.plain`). They read as links, and are easy to miss.

## Why

The redesign mockup styled "New session" as a real button (`docs/superpowers/specs/2026-12-07-visual-redesign/accents-mockup.html:46`, `.new`): `surface` background, a 1px `line` border, `--r-btn` (8px) corners, 600 weight in `text`, padding 8px 16px, aligned to the start, with a "+" before the label ("+ New session").

During the build the single button at the top of the list became one per project (spec, "New session", Claude's call), and it took the `plain` variant; the mockup's styling was lost. This is drift from the mockup.

Add project is `plain` by the spec ("Add project, Settings and Quit, quiet, in `muted`"). Giving it the same style as New session is a new decision by the user (2026-12-07), so that it is obvious as a button. Settings and Quit stay plain.

## Want

- New session and Add project use the mockup's outlined style: `surface` background, 1px `line` border, `--r-btn` corners, 600 weight, `text` colour, padding `--space-2` `--space-4`, not stretched to the row's width.
- Both labels start with "+": "+ New session", "+ Add project". Keep the accessible names "New session" and "Add project" (the "+" is `aria-hidden`), so the tests and screen readers are unchanged.
- The style is a `Button` variant (for example `outline`) in `web/src/ui/Button.module.css`, not one-off CSS in `StreamList.module.css`.
- Hover gives a small change (for example the border in `text-2`), and keyboard focus keeps the 2px accent ring.
- Checked in a browser, light and dark, all three accents (memory: UI needs a browser check), including that the per-project buttons don't make the list feel busy with several projects.

## Test first

- `web/src/ui/ui.test.tsx`: `<Button variant="outline">` gets the outline class.
- `web/src/components/StreamList.test.tsx`: New session (in each project) and Add project are found by their names and use the outline variant.
