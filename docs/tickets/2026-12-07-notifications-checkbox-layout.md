---
title: The Desktop notifications checkbox sits above its label, centred
type: bug
status: done
found: 2026-12-07, screenshot of Settings (headless Edge, light and dark)
closed: 2026-12-07, branch fix/notifications-checkbox
---

## What happens

In Settings → Notifications, the checkbox is drawn centred on its own line, with "Desktop notifications" centred below it, instead of a checkbox with its label beside it.

## Why

Not confirmed. The label has both `styles.field` and `styles.check` (`web/src/components/SettingsPage.tsx`). `.check` asks for a row (`SettingsPage.module.css:51`), so a later or more specific `.field` rule may win and stack the two. The screenshot ran headless, where the browser has no notifications and the box is disabled, so check a normal window too.

## Want

The checkbox at the left, with its label beside it on the same line, like any other checkbox.

## Fix

`.field` sets `flex-direction: column`, and `.check` never set it back, so its `align-items: center` centred both pieces in a column. `.check` now sets `flex-direction: row`. Checked by screenshot. It is the only label using `.check`.
