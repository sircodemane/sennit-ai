---
status: active
decided-by: user
summary: When Sennit's own workflow interrupts a session it also stops every live task, unlike the person's Stop.
terms: Stop, Interrupt, Live task, Ambient task
---

# Workflow interrupts stop every live task

Context: the background tasks spec (`docs/superpowers/specs/2026-12-09-background-tasks-design.md`, § Design, "Workflow interrupts stop everything", marked there as the spec author's call and approved with the spec). The code is the `stopTasks` option of `SessionManager.interrupt` in `server/sessions/manager.ts`, used by `server/workflow/runner.ts`.

Decision: an interrupt made by the workflow runner (pause, replan, approve, request changes and the rest) interrupts the turn and then stops every live task, watchers included. The person's Stop and the interrupt route do not.

Why: sparing background tasks is set for the whole Claude process, so on its own it would let a leftover agent keep editing a clone while the next task starts there. Stopping everything in the workflow case trades the person's background work for a clone that is safe to reuse.
