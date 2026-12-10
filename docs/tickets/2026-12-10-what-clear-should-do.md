---
title: Sennit doesn't know what /clear means
type: feature
status: open
found: 2026-12-09, raised by the user while designing the background task tray
---

## Now

Sennit sends `/clear` to Claude as ordinary text. The page keeps every event in the session's log. The chat, the subagent panel and the background task tray all still show everything from before.

## Why

The user thinks the Claude CLI treats `/clear` as a fresh start, much like a new session. If so, Sennit's view of the session no longer matches Claude's.

## Want

To be decided. The user's own framing: maybe the real answer is "should I just be starting new sessions?"

## Notes

- First find out what headless `/clear` actually does. Does a new `system/init` arrive with a new `session_id`? Do background tasks survive it?
- The background task design (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`) adds a `tasks.cleared` log marker that hides finished tasks and agents. Whatever `/clear` ends up doing can reuse it.
