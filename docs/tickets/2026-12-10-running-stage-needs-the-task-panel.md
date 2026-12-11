---
title: In the running stage, approving a task and reading its review both need the task panel, which is hidden on smaller screens
type: qol
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/12
found: 2026-12-10, the user running a feature on a smaller screen
---

## Now

When a task reaches your review, Sennit opens its diff on the left (`web/src/featureActions.ts:62-66`). The screen has Diff, Implementer and Agent review tabs (`web/src/components/feature/FeatureLeft.tsx:94-136`), but nothing to act on the task. Two things send you to the task panel:

1. **Approve and Request changes are only in the panel** (`web/src/components/feature/TaskRow.tsx:74-90`), as are Retry, Approve anyway, Edit task, Skip and Nudge for a task that needs you. When the feature view is under 1040px wide, the panel is hidden behind a **Tasks** button and opens as a 380px overlay over the left pane (`web/src/components/feature/FeatureScreen.module.css:142-153`). So you either read the diff or see the buttons, not both. Opening a link from the panel closes it again (`openFromPanel`, `web/src/featureActions.ts:55-58`). The **Tasks** button doesn't show that something is waiting for you (`web/src/components/feature/FeatureScreen.tsx:16-18`).
2. **The Agent review tab shows only the review's issue list** (`web/src/components/feature/ReviewList.tsx`): for each round, its pass and round, "Clean" or a count, and each issue's severity, file and problem. The reviewer's full output (what it checked, why it passed or failed) is only in the reviewer's session. You get there from the "review N" link in the task panel (`TaskRow.tsx:56-67`), not from the Agent review tab, though each review record already has that session's id (`ReviewRecord.sessionId`, `shared/workflow.ts:37`).

## Want

- The task screen has the task's actions while they apply: Approve and Request changes… when the task is in your review; the needs-you reason and Retry, Approve anyway, Edit task, Skip and Nudge when it needs you. They stay in the panel too, and do the same thing in both places.
- The **Tasks** button shows when a task is waiting for you (a badge or the needs-you colour), so a closed panel doesn't hide it.
- Each round in the Agent review tab opens the reviewer's full output: at least a link to that round's reviewer session, like "review N" in the panel. Better: show the reviewer's session in place, as the Implementer tab does for the implementer's. Fixer sessions are reachable from the task screen too.

## Test first

- In `web/src/components/feature/FeatureScreen.test.tsx`, which covers the task screen: a task in `your_review` shows Approve on its Diff tab, and pressing it sends `{ type: 'approve', taskId }`.
- In `web/src/components/feature/ReviewList.test.tsx`: a round links to its reviewer session (`sessionId`).

## Notes

- One action component shared by the panel and the task screen keeps them the same. `useFeatureAct` (`TaskRow.tsx:35`) already holds the busy and error state.
- Related: `2026-12-10-subagent-panel-hidden-at-1280.md` (another panel lost on the same screen size), `2026-12-10-finished-feature-looks-stalled.md`, `2026-12-10-spec-gets-no-agent-review.md`.
