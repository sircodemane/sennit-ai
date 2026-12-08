---
title: The background task badge stays after the task has died
type: bug
status: done
found: 2026-12-07, noticed by the user in a resumed session
closed: 2026-12-07, branch fix/background-badge
---

## What happens

1. Start a background task in a session (here, a PowerShell `Start-Sleep 300`).
2. Quit Sennit while it runs, then start Sennit again and resume the session.
3. The header still says "1 background task", hours later, though no such process is running.

## Why

The header takes its count from the last `background` event in the session's log (`web/src/components/Conversation.tsx:25`). When Claude exits, the server sets its own `backgroundTasks` to 0 (`server/sessions/manager.ts:514`) but logs no `background` event. On resume, Claude 2.1.337 reports the old task as `stopped` (`task_notification`, reason `unfinished_at_resume`) but sends no new, empty task list. So the old list stays the latest one until another background task changes it.

## Want

The badge counts only tasks that are really running. After Claude exits, for any reason, it shows none. Sessions already logged with a stale list should show none too.

## Evidence

Sennit session 2634b563, events.jsonl: seq 695 (2026-12-07T18:20:59Z) lists task `bl2oov6y0`; seq 711 is `session.exited`; seq 714 marks the task `stopped`; no later `background` event.

## Test first

A session that exits with a background task running, then resumes, shows no badge.

## Notes

Likely fix: the header uses the server's `backgroundTasks` count, which is already reset on exit, instead of working it out from the log. That also covers old logs. The existing test "shows the header with model and background task count" (`web/src/components/Conversation.test.tsx:139`) feeds the count through events and would need updating.

## Fix

The header shows the server's `backgroundTasks` count from the session summary, which resets when Claude exits and starts at 0 when a session is loaded. It no longer reads the log's last task list, so sessions already logged with a stale list show no badge either. A manager test covers the restart case.
