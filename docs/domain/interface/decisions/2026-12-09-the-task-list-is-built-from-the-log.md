---
status: active
decided-by: user
summary: The page builds the background task list from the session's log and the server sends only which tasks are live, so finished tasks and Clear survive a restart; the tray replaces the header chip.
terms: Task tray, Background task, Live task, Finished task, Clear marker
---

# The task list is built from the log

Context: the background tasks spec (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`, § Approaches considered, "picked" by the user, and § Design). The spec author's calls ("my call") on nested tasks and on which kinds get an output view were approved with the spec. The code is `web/src/backgroundTasks.ts` and `web/src/components/TaskTray.tsx`.

Decision: the tray's list is built by the page from the session's event log, like the subagent list. The server sends only the set of live task ids and stays the authority on what is alive. A task counts as running only when its id is live, so after a restart a task with no end event and no live id counts as stopped. Finished tasks, their summaries and start times, and the clear marker all come from the log. The tray sits above the message box and replaced the header chip.

Why, as the spec gives it: the log makes finished tasks, summaries, start times and Clear survive a restart "for free", and a tray that says "running" about something that is not running is the worse failure. The alternatives were a full per-session task list kept by the server (it would have to rebuild finished tasks from the log after a restart, duplicating the page's work, and every session in the list would carry its tasks over the socket) and a route fetched when the tray opens (the collapsed line needs names and a count at all times, so it would end up polling). The spec names the cost: the timeline code grows. The header chip was removed because it showed only a count and was easy to miss.
