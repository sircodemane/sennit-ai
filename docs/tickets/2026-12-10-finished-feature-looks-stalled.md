---
title: A finished feature looks stalled, with no word on what comes next
type: qol
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/9
found: 2026-12-10, the user's first New feature run (task-tray-papercuts): it finished and read as stuck
---

## Now

When the last task is approved, the feature moves to `done` and pushes (`server/workflow/machine.ts:159-166`). Then:

- The feature's dot goes idle (`web/src/featureLabels.ts:59`), the same as a feature waiting on nothing in the middle of a run.
- The stage strip shows Requirements, Planning and Running as done, then Testing and Finalize greyed, with only a "Coming later" tooltip (`web/src/components/feature/TaskPanel.tsx:17-41`). It reads as if Sennit is about to move on to Testing.
- The panel's only done text is "Branch sennit/… has all N tasks approved." and the clone's path (`TaskPanel.tsx:166-175`). It doesn't say the feature is finished, where the work is now, or that merging the branch is up to you.

The user watched it finish, saw nothing to press, and took it as stalled.

## Want

- A finished feature says so plainly, and says what is left for you: the branch is in your checkout (or, when the push is pending or the push gate is off, still only in Sennit's clone) and merging it is yours.
- The stage strip doesn't make stages that aren't built look like the next step.
- A finished feature is told apart from an idle one in the feature list.

## Notes

- Generic: this is for any project's features, whatever the person does after a branch lands (merge, open a PR, test by hand).
- When Testing and Finalize are built they take over part of this; until then the done screen is where a feature ends.
- With the push gate on `ask` there is already a push prompt; the wording should fit all three push gate settings.
