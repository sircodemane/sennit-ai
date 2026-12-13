---
status: active
decided-by: user
summary: The person's Stop ends only the running turn; background shells, monitors and agents keep running and are stopped one by one.
terms: Stop, Background task, Live task, Interrupt
---

# Stop ends the turn and spares background work

Context: the background tasks spec (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`, § Goals, § Anti-goals and § Constraints and facts). The code starts Claude with `perTaskStopAffordance` (`server/claude/connection.ts`) and stops tasks with `SessionManager.stopTask` (`server/sessions/manager.ts`).

Decision: Stop ends the turn and nothing else. Background tasks survive it, and each is stopped on its own with its own stop action. Pressing Stop that kills background work counts as a failure of the design.

Why: the person often has dev servers, watchers or long agents running that must outlive an interrupted turn, and an interrupt that kills them loses work silently. A consequence, not a stated reason: sparing them means a task can be forgotten, so every live task is listed and stoppable.
