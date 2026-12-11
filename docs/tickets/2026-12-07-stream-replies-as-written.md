---
title: Stream Claude's replies as they are written
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/3
found: 2026-12-07, raised by the user alongside the turn activity indicator
---

## Now

A reply appears all at once when Claude finishes it. Sennit starts Claude without `--include-partial-messages` (`server/claude/connection.ts:127-131`), so the CLI sends only whole `assistant` messages. Every event Sennit gets is appended to the session's log and broadcast to the page (`server/sessions/manager.ts:365-371`).

## Want

Claude's text appears in the conversation as it is written, as in Claude Code, so the page feels alive rather than cold (the user, 2026-12-07). When the reply is complete, the finished message takes the streamed text's place with no visible jump.

Proposed by Claude:

- Stream reply text only. Tool calls still appear once complete (their input streams too, as JSON fragments, which isn't readable mid-way). Thinking text isn't shown, as now.
- Top-level replies first. Subagent replies (frames with a `parent_tool_use_id`) can stream later if wanted.
- The live token count in `2026-12-07-turn-activity-indicator.md` comes from the same frames (`message_delta` usage), so build both on the same handling.

## Why

Expected shape, to be confirmed by a spike on the current CLI (the stream-json spike never tried it): with `--include-partial-messages` the CLI adds `{type: "stream_event", event, parent_tool_use_id, session_id, uuid}` frames, where `event` is the Messages API's raw stream event (`message_start`, `content_block_start`, `content_block_delta` with `text_delta` / `thinking_delta` / `input_json_delta`, `content_block_stop`, `message_delta` with usage, `message_stop`). The whole `assistant` message still follows, as now.

## Notes

- Don't log the fragments. Translate text deltas into a transient event that is broadcast but not appended to `events.jsonl` (the log would grow by a line per few characters, and every replay would redraw them). The whole `assistant` message is logged as now and replaces the draft.
- Batch on the server (for example every 50 ms) so a fast reply isn't hundreds of SSE messages a second.
- A tab that opens, or reconnects, mid-reply has missed earlier fragments. Keep each session's current draft text in memory on the server and send it with the session's events, or the tab shows nothing until the reply is done.
- Interrupted mid-reply (Stop, Interrupt and send): find out in the spike whether the CLI still sends the partial `assistant` message. Either way a draft must not linger after `turn.done`; drop it, or keep it marked as stopped.
- Rendering: Markdown that is half-written (an unclosed code fence or table) re-parses on every update and can flicker. Throttle re-renders (once per animation frame at most), and consider rendering the draft as plain text until it completes, if flicker is bad.
- The timeline is virtualised: the growing row must be re-measured as it grows, and the stick-to-bottom effect (`web/src/components/Conversation.tsx:51-54`) must follow it.
- FINDINGS should get a row for partial messages once the spike runs.

## Test first

- Spike first: run the real CLI with `--include-partial-messages`, record the frames for a plain reply, a reply with a tool call, a subagent, and an interrupt mid-reply. Confirm the shape above.
- Server: a fake Claude emitting `stream_event` text deltas produces transient events that reach the page but not `events.jsonl`; the final `assistant` message is logged once.
- Page: deltas build a draft item; the final message replaces it with the same text; `turn.done` with no final message removes (or marks) the draft.
