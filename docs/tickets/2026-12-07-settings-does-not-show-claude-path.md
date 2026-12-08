---
title: Settings does not show which Claude Sennit found
type: qol
status: open
found: 2026-12-07, preparing the "Claude binary" manual check
---

## Now

Settings shows only `health.claude.message` (the version) under the Claude path box (`web/src/components/SettingsPage.tsx:204`). The server already sends `path` (`server/health.ts:16`), and nothing in the page uses it. The check says "Health shows the version and path", so it cannot pass as written.

## Want

Either show the path in Settings, or reword the check on all three OSes. Showing it seems more useful: with several installs you can't otherwise tell which one runs. For an npm install whose wrapper runs a script, `path` is node's, so show the script too.

## Notes

Also reword the check to say how to run it: "clear `claudePath`" means leave the Claude path box empty, and a native `claude.exe` anywhere on PATH wins over npm's `claude.cmd` (`server/claude/binary.ts:43`), so it must be taken off Sennit's PATH.
