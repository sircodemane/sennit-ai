---
title: Show that a turn is in progress, even when nothing new is drawn
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, 48380eb
---

## Now

During a turn, the conversation only changes when a new item arrives (a reply, a tool call, a result). While Claude thinks, or a long tool runs, nothing moves, and it can look stuck. The only sign of work is the session's status dot in the sidebar. Claude Code's CLI shows an animated icon with a status word, a timer and a token count that update throughout the turn.

## Want

While a turn runs, a spinner with a short status line sits at the bottom of the conversation, above the message box, and goes away when the turn ends. It doesn't need to copy the CLI (the user, 2026-12-07).

Proposed by Claude:

- The status says what is happening, from events Sennit already has: "Thinking…" when Claude is between steps, "Running Bash: npm test" (tool name and a short form of its input) while a tool call has no result yet, and "Waiting for you" while a card is open. Plain words rather than the CLI's playful verbs, because they tell you what is going on.
- An elapsed timer from the start of the turn (`0:42`).
- Optionally, output tokens so far, summed from each reply's `usage`. It updates once per reply, not continuously (see Notes).
- Respect `prefers-reduced-motion`: no animation, just the text.
- Not shown when the session is idle, even with background tasks running (the header already counts those).

## Why

What Sennit has to work with:

- Turn state: the CLI's `session_state_changed` (`running`, `requires_action`, `idle`) becomes a `state` event (`server/claude/translate.ts:109`; `ClaudeState`, `shared/types.ts:4`).
- The tool in flight: a `tool.call` without its `tool.result` yet, which `web/src/timeline.ts` already pairs up.
- Usage: every `assistant` frame has `message.usage` (`output_tokens` and others), and `result` has `duration_ms`, `usage` and `num_turns`. Sennit doesn't keep these today.

## Evidence

The CLI's `system/thinking_tokens` frames (`estimated_tokens`, `estimated_tokens_delta`) look like a live counter but aren't, as Sennit runs it: in session 2634b563, raw.jsonl, ten of them arrive within 1 ms at 01:40:25.118, just before the assistant message. The CLI's own live counter comes from streamed partial messages, which Sennit doesn't request (`--include-partial-messages` is not among the launch flags, `server/claude/connection.ts:127-131`).

## Notes

- A live, smoothly updating token count (and text appearing as Claude writes it) needs `--include-partial-messages` and handling `stream_event` frames. That is a larger change with many more frames per turn; a separate ticket if wanted.
- The timer runs in the page (one interval while a turn is running), not from server events.
- When the turn starts: the first `state: running` after a user message. A turn started by a finished background task (FINDINGS #7) has no user message; the timer starts from the `running` state then.

## Test first

In `web/src/components/Conversation.test.tsx` (fake timers): a running session shows the indicator with "Thinking…"; with an unanswered `tool.call` for Bash it shows "Running Bash: …"; the timer reads `0:05` after five seconds; an idle session shows nothing.
