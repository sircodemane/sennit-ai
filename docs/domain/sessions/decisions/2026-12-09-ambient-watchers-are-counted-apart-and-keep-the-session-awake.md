---
status: active
decided-by: user
summary: Ambient tasks are left out of the running count, listed on their own "Watching" line with a stop action, and still keep the session awake.
terms: Ambient task, Live task, Sleep, Background task
---

# Ambient watchers are counted apart and keep the session awake

Context: the background tasks spec (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`, § Goals, "The count is honest, and nothing dies unseen", marked as the user's decision). The code keeps them in `liveTasks` marked `ambient` (`server/sessions/manager.ts`).

Decision: tasks Claude flags as ambient do not count in "N running". They show on their own "Watching (N)" line, each with a stop action, and they keep the session from sleeping like any other live task.

Why: the earlier header count included an unseen watcher that kept the process alive, so it never went to zero and showed stale. Hiding watchers from the count would fix that but let sleep kill one the person asked for, and counting them would keep the count misleading. Separate and visible costs one more line in the tray.
