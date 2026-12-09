---
title: The task editor hides a dependency on a task moved below it, so it can't be unticked
type: bug
status: done
found: 2026-12-08, final review of part 2 plan 3 (workflow UI)
closed: 2026-12-08, fixed in TaskEditor.tsx `dependChoices`
---

## What happens

1. A feature in plan review has task 2 depending on task 1.
2. In the task editor, move task 2 up above task 1.
3. Task 2's **Depends on** list no longer shows task 1 (it only lists earlier tasks), but the dependency is still in the draft.
4. Save is refused by the server (order must respect dependencies), and there is no checkbox to untick the dependency. The only way out is to move the task back.

## Why

`web/src/components/feature/TaskEditor.tsx` builds each card's checkboxes from the saved tasks above it only (`earlier`, around line 201). A dependency on a task that is now below the card, or on an id no longer in the draft, has no checkbox.

## Want

Every dependency a task holds is shown and can be unticked, wherever that task now sits. One that comes after the task is marked so the person sees why Save will refuse it. A dependency on a task no longer in the list is shown as removed and can be unticked too. New dependencies can still only be added on earlier saved tasks.

## Test first

In `TaskEditor.test.tsx`: move task 2 above task 1, then task 1's card (now second) offers an unticked `1` and task 2's card (now first) shows a checked `2 (comes after this task)` checkbox (numbers are current positions); unticking it and saving sends `dependsOn: []`.
