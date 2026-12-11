---
title: Allowed and denied tool calls fold in with the tool calls around them
type: qol
status: done
found: 2026-12-10, raised by the user
closed: 2026-12-11, buildTimeline puts an answered permission or gate card's verdict on its call (action.decision), so it folds; denials count in the fold summary
---

## Now

Two or more adjacent plain tool calls fold into one row, such as "Ran 3 commands, read 2 files" (`foldRuns`, `web/src/timeline.ts:323-340`; `runSummary`, `:355-365`). Tool calls that went through a permission or gate card don't fold:

- **The answered card is a row of its own.** `decision.open` adds a top-level `decision` item (`timeline.ts:111-123`). After you answer, it stays as a one-line "✓ Allowed …" or "✕ Denied …" row (`web/src/components/ClosedDecision.tsx`), and any non-action item ends a fold. A stretch of reads and commands with one allowed `git push` in the middle shows as fold, tool call, Allowed row, fold.
- **A denied call is never "plain".** Its result comes back as an error, and `isPlainCall` (`timeline.ts:320`) leaves out every call whose result failed, so a denied call always stands alone.

## Want

- A permission or gate card you have answered (allowed or denied) becomes part of its tool call, not a row of its own. The call's row shows the verdict next to it ("✓ Allowed", "✕ Denied", "with your note"), and opening the row shows your note.
- An allowed call then folds like any other plain call.
- A denied call folds too, and the fold's summary counts it, for example "Ran 3 commands (1 denied)". Calls that failed for other reasons still stand alone, as now, so real errors stay visible.
- Unchanged:
  - An open card stays where it is, as a full card, until you answer it.
  - A card with no `toolUseId`, or whose tool call isn't in the log, stays a row of its own.
  - Question and plan cards (`decisionKind` `question` and `plan`) keep their own rows: their answers are content, not a yes or no.
  - A withdrawn card stays a row of its own: nobody answered it, and the call may not have run.

## Test first

In `web/src/timeline.test.ts`:

- Bash, then Bash with a card that was allowed, then Bash: `foldRuns(buildTimeline(...))` gives one `run` of 3 and no `decision` item, and the middle action carries the verdict.
- The same with the middle card denied, with a note: still one run of 3; `runSummary` says "Ran 3 commands (1 denied)"; the denied action carries the note.
- A card whose `toolUseId` matches no action stays a `decision` item.

## Notes

Proposed by Claude:

- **Do the join in `buildTimeline`.** Each decision already has the `toolUseId` of the call that asked (`Decision.toolUseId`, `shared/types.ts:68`; set in `server/claude/translate.ts:102`), and `buildTimeline` already follows it to place cards under subagents (`timeline.ts:227-233`).
  - When a permission or gate decision closes as answered and its call is in `actions`, record the verdict on the action (for example `action.decision = { outcome, note }`) and drop the `decision` item.
  - `isPlainCall` then treats a call whose failure is your denial as plain.
- **Cards inside a subagent.** A card raised by a subagent's call would then show under that subagent's call (in the panel or inline), not at the top level with an `agentLabel`. That's arguably better, but check it against the subagent panel and `topAgentFor` (`web/src/components/Conversation.tsx`).
- **The page will shift.** Answering a card turns it from a full card into a small mark on a folded row, so the conversation jumps up. That's acceptable for a card you just answered, but keep the scroll position stable if you're reading further up.
