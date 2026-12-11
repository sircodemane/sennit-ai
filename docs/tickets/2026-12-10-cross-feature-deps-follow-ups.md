---
title: Small follow-ups from the cross-feature dependencies reviews
type: qol
status: done
found: 2026-12-10, task and final reviews of the connected-deps branch (plan docs/superpowers/plans/2026-12-10-connected-plan1-dependencies.md)
closed: 2026-12-11, 2db0328 (batch E merges; the items kept or dropped are under Notes)
---

## What happens

The reviews of plan 1 of connected workstreams (spec `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`) left these minor items. None loses work. Each can be done on its own; several fit naturally into plan 2 or plan 3.

Parked at the final review:

- **A settings save during a task edit can start a task without a start commit.** If `set_tasks` drops every external ref from a `ready` blocked task while the person saves settings, `gates_changed` can run first, with no clone in its context, and start the implementer with `startCommit` unset (no Diff link, no leak check). Fix: `gatesChanged` requires the task's external state to be `met`, or `setTasks` clears `ready` when a task's external refs change (`server/workflow/machine.ts` `gatesChanged`, `server/workflow/runner.ts` `setTasks`).
- **Remove dependency after a partial stack keeps the earlier merge.** When a link stacks one upstream and then fails on a later one, removing the failing dependency leaves the first merge in the branch. Probably fine (it was wanted), but the panel should say so.
- **Duplicate React key** on two identical "Waiting on …" lines in `web/src/components/feature/TaskRow.tsx` (two features with the same title and task number). Plan 3 reworks this UI.
- **`recheck` ignores `feature.blocked`**: a legacy worktree feature with new cross-feature refs could be started by an event. Effectively impossible today.

Deferred from task reviews:

- `git.ts` `submodulePathFor`: the pattern string `'^submodule\..*\.url$'` loses its backslashes (`\\.` intended); harmless because a second regex filters.
- `deps.ts` `normalizeRemote`: a Windows local origin (`D:\a\b`) parses as scp-like, and an ssh port stays in the host, so `sameRepo` can miss and snapshot instead of stack.
- `git.ts` `excludeLocal` writes glob characters (`*`, `[`, leading `#`) verbatim as patterns; its errors quote the resolved absolute path rather than what the agent typed.
- `git.ts` `stackMerge` swallows a failed `merge --abort`.
- Snapshots follow the machine's global `core.autocrlf`, not the checkout's (the runner test accepts `\r?\n`).
- An upstream deleted mid-link shows `link_failed` with raw git text instead of `dependency_lost` (Retry recovers).
- The `dependency_lost` detail for a deleted upstream shows its UUID; record the upstream title with the ref.
- `dependencies_changed` reads the dependent clone's HEAD on every upstream change; a missing clone logs an error each time.
- `read_feature`'s changed files for a stacked dependent include the upstream's merged files (`baseCommit..target`); plan 2's conflict warnings should use the feature's own changes.
- A re-plan or edit asks for confirmation even when every dependent task is already approved.
- On POSIX the leak needles include a useless backslash form of the home path.
- Missing tests: `stackMerge` non-conflict failure, `excludeLocal` with a Windows absolute path in another case, snapshot clean-up after `remove`, the `"; "` join of several lost details, a re-plan hitting both refusals.

## Want

Each item fixed or consciously dropped.

## Notes

Fixed in batch E (2026-12-11):
- A ready task starts only once its external state is `met`. `recheck` respects `feature.blocked`.
- A failed link to a deleted upstream reads `dependency_lost`, and the detail names the upstream by title.
- The partial-stack conflict text says the earlier merges stay, and that the person merges the branch themselves (Sennit has already aborted its merge).
- Re-plan/edit confirmations skip dependents whose task is approved or skipped.
- The backslash leak needle is Windows-only.
- The submodule pattern is escaped.
- `normalizeRemote` handles drive paths and ssh ports.
- `excludeLocal` escapes glob characters and quotes what the agent typed.
- `stackMerge` reports a failed abort.
- The missing tests were written, apart from the one dropped below.

Fixed before batch E: the duplicate "Waiting on" key (the request lines are now keyed by id as well), and `read_feature` listing upstream files (`ownChangedFiles`).

Dropped:
- Snapshots following the global `core.autocrlf`: the dependent's own clone does the same.
- Reading HEAD on every `dependencies_changed`: the event can start a task and needs it. A missing clone is already broken.
- The `excludeLocal` test with a Windows path in another case: Node's `path.win32.relative` is case-insensitive already.
