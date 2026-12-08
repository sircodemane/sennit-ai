---
title: The Desktop notifications checkbox sits above its label, centred
type: bug
status: open
found: 2026-12-07, screenshot of Settings (headless Edge, light and dark)
---

## What happens

In Settings → Notifications, the checkbox is drawn centred on its own line, with "Desktop notifications" centred below it, instead of a checkbox with its label beside it.

## Why

Not confirmed. The label has both `styles.field` and `styles.check` (`web/src/components/SettingsPage.tsx`). `.check` asks for a row (`SettingsPage.module.css:51`), so a later or more specific `.field` rule may win and stack the two. The screenshot ran headless, where the browser has no notifications and the box is disabled, so check a normal window too.

## Want

The checkbox at the left, with its label beside it on the same line, like any other checkbox.
