---
title: Small rough edges left in the background task tray
type: bug
status: done
found: 2026-12-10, final review of feat/background-tasks
closed: 2026-12-10, built as a Sennit feature on sennit/task-tray-papercuts (f30cbb7..6df013d)
---

Each of these was judged too rare, or unreachable from the UI, to hold up the merge.

1. **Clear doesn't remove tasks orphaned by a hard crash.**
   - When Sennit is killed or the power goes, no `session.exited` is logged. Those tasks show as "stopped", but `clearedIds` never counts them as ended, so Clear leaves them.
   - Fix: record the live ids in the `tasks.cleared` event, and count every task listed before the marker as cleared unless it is live (`web/src/backgroundTasks.ts`).
2. **An open output box disappears when its shell finishes.** The row moves into the collapsed Finished fold. One option is to open Finished automatically when a row with an open box lands there.
3. **A failed Clear is silent** in both the tray and the panel (`.catch(() => undefined)`).
4. **The stop route answers 400 "Claude is not running for this session"** when no process exists, where the output route answers 409. The UI can't reach this today, because Stop only shows on live rows.
