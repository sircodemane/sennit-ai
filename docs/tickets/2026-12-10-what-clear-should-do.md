---
title: Sennit doesn't know what /clear means
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/14
found: 2026-12-09, raised by the user while designing the background task tray
---

## Now

Sennit sends `/clear` to Claude as ordinary text. The page keeps every event in the session's log. The chat, the subagent panel and the background task tray all still show everything from before.

## Why

The user thinks the Claude CLI treats `/clear` as a fresh start, much like a new session. If so, Sennit's view of the session no longer matches Claude's.

## Want

To be decided. The user's own framing: maybe the real answer is "should I just be starting new sessions?"

## Notes

- How the user actually works (2026-12-10): one long-lived session, reset with `/clear` again and again, rather than a new session per task. The background task tray piled up across those clears until it was long enough that the user cleared it by hand. So `/clear` is a main path, not an edge case, and the tray's own clear is standing in for it today.

- First find out what headless `/clear` actually does. Does a new `system/init` arrive with a new `session_id`? Do background tasks survive it?
- The background task design (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`) adds a `tasks.cleared` log marker that hides finished tasks and agents. Whatever `/clear` ends up doing can reuse it.
