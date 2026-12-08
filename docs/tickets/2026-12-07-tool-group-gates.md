---
title: Tool group gates, starting with file changes
type: feature
status: done
found: 2026-12-07, agreed with the user after a Write = ask rule let an Edit through with no card
closed: 2026-12-08, feat: files tool group for gate rules
---

## Now

A rule matches one tool name. `shell` is the only name that covers several (`server/gates/engine.ts:57`). "Ask before changing files" takes a rule each for `Write`, `Edit` and `NotebookEdit` (and `MultiEdit`, still listed in `shared/tools.ts`), and a person who adds only `Write` can believe they are covered.

## Want

One rule covers every file-editing tool, for example a `files` group, offered with the other tool suggestions (`web/src/components/SettingsPage.tsx:9`) with a hint saying which tools it covers.

## Notes

- Limit to state in the page: shell commands can still write files, and a file group does not catch that.
- To decide: the group's name, whether other groups are wanted, and how a single-tool rule and a group rule combine when both match.
- Decided: the group is `files` (Write, Edit, NotebookEdit, MultiEdit), case-insensitive. A group rule and a single-tool rule combine like any two matching rules: the strictest action wins. Other groups are not wanted for now.
