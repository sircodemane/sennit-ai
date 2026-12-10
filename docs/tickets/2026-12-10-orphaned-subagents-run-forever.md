---
title: Subagents orphaned by a crash show as running forever in the panel
type: bug
status: done
found: 2026-12-10, spec review for task-tray-papercuts
closed: 2026-12-10, built as a Sennit feature on sennit/sennit-bugs (7d250bd..f66b5a1)
---

## What happens

After a hard crash (Sennit killed, power loss), subagents that were working stay in the
panel's running list for good, and Clear can't remove them.

## Why

`agentInfo` (web/src/timeline.ts:302-309) reports an agent as running when it has no result
and isn't marked stopped. `stopped` is set only on `turn.done` or `session.exited`
(timeline.ts:213-219); a hard crash logs neither. `shownAgents` (web/src/subagents.ts:11)
never hides running agents, so ids in `cleared` don't help.

## Want

After the process is gone, an agent that never finished shows as stopped, and Clear can
hide it.

## Notes

- Related: 2026-12-10-task-tray-papercuts.md, which fixes the tray side of the same crash
  case by recording live task ids in `tasks.cleared`.
- Telling "process gone" from "still working" is the hard part: a later `session.started`,
  or a `tasks.cleared` logged with no process, are candidates.
