---
title: Small follow-ups from the clone-per-feature reviews
type: qol
status: open
found: 2026-12-08, task and final reviews of the clone-per-feature branch (merged at 7f9b783)
---

## What happens

The reviews of the clone-per-feature work (spec `docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`) left these minor items. None loses work or touches the person's checkout. Each can be done on its own.

Behaviour:
- **Delete dialog count flicker.** `web/src/components/feature/DeleteFeature.tsx`: the unpushed-count effect depends on the `clone` object. Every `feature.updated` broadcast resets the count and briefly disables Delete while it fetches again. Depend on `feature.id` and the clone's path instead.
- **Extra push on unrelated saves.** `server/http/routes.ts` calls `workflow.gatesChanged()` on every settings save. If the gate is already `auto` and a push is in flight, a second, harmless push runs. Call it only when a `pushBack` gate actually changed.
- **Misleading text when git is missing.** `server/workflow/git.ts` `pushBack`: any `ENOENT` from `git worktree list` is reported as "Sennit can't find your project folder", even when the `git` program itself is missing.
- **Shutdown can hang on a push.** `server/workflow/runner.ts` `shutdown()` waits for a running push, which can take up to the 10-minute git timeout. Use a shorter timeout for local pushes.
- **Unpushed count after rewritten history.** `runner.unpushed` counts `pushed..HEAD`. After an agent rewrites history in the clone, commits that already reached the checkout under other hashes are counted. This only errs toward warning.
- **Folder deletion on Windows.** `makeDeletable` doesn't clear a read-only attribute on folders. Git never makes such folders; a folder copied in by `.worktreeinclude` might.

Tests:
- `server/workflow/git.test.ts` has no direct test that `core.autocrlf` / `core.eol` copied from the checkout apply at checkout.
- The Windows branch of the `makeDeletable` test checks only that a writable file stays writable, not that its mode is unchanged.
- Never run on macOS or Linux, so it still needs one run there:
  - the symlinked-include test, which skips on Windows without symlink rights;
  - the checks that the checkout's object file modes are unchanged.
- `web/src/components/feature/TaskPanel.test.tsx`: the done message's clone path isn't asserted, and the `shared/workflow.ts` import is out of order.
- `server/http/routes.test.ts`: the folder-list test relies on `projects.worktrees` returning only the project folder for a non-git path.
- `server/workflow/runner.test.ts`: the missing-project push test doesn't assert the failed next session it also causes.

Tidy-ups:
- `TaskPanel.tsx` computes `feature.clone ?? feature.worktree` twice; use one local.
- `git.test.ts` still names its clone paths `wt` / `wt2`.
- `DeleteFeature.tsx` shows the legacy worktree line with the raw path, not `displayPath`.
- `machine.ts` import list wraps oddly around `pushPending`.

## Flaky test

`server/app.settings-writes.test.ts`, "M1: a cache save racing gate saves…", fails about 1 run in 10, even on its own. It reads the stored settings after a fixed 300 ms wait. The clone branch changed only 5 lines of settings validation, so this is probably older. Wait for the write to finish (or poll until the row is the last change) instead of a fixed sleep.

## Want

Each item above fixed or knowingly dropped, and `npm test` green 10 times in a row.
