---
title: The background task badge can't be opened to see or manage the tasks
type: feature
status: open
found: 2026-12-08, raised by the user while watching part 2 plan 1 being built
---

## Now

When Claude starts background work, the session header shows a chip such as "2 background tasks" (`web/src/components/Conversation.tsx:140`). That is all you get. You can't see which tasks they are, what they're doing, how long they've run, or what they've printed, and you can't stop one.

## Why

- The server already gets more than a count. `background_tasks_changed` carries each task's id and description, which becomes a `background` event (`server/claude/translate.ts:118-123`). `task_started` / `task_progress` / `task_updated` / `task_notification` become `task` events with status, description and summary (`translate.ts:114-117`).
- The manager keeps only `tasks.length` (`server/sessions/manager.ts:557-558`), and the summary sent to the page carries only `backgroundTasks: number` (`shared/types.ts:67`). The chip is plain text, not a button.

## Want

- The chip opens a list of the session's running background tasks: what each one is, its status, and how long it has run.
- From the list you can see a task's latest output and stop a task.
- Background work matters for "is this session really done?" (FINDINGS #7: a finished background task can start a turn on its own), so the list should make clear what is still running.

## Notes

Open questions, to settle when this is picked up:

- **How to read output and stop a task.** Claude has `TaskOutput` / `TaskStop` (formerly `BashOutput` / `KillShell`) for itself. Can Sennit ask for these over the control channel, or does it have to ask Claude in a message, or find the output file itself? Needs a spike.
- **Which tasks.** Background shells, background subagents and monitors all come through as tasks. Show them all, or group by kind?
- **Done tasks.** Keep finished tasks in the list for a while with their summary, or only running ones?
- Related: `2026-12-07-background-task-badge-stays-after-restart.md` (the count now comes from the server and resets on exit; keep that).
- UI change: check it in a browser, not only jsdom.
