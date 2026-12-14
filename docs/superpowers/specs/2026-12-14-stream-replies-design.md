# Stream Claude's replies as they are written (issue #3)

Status: approach picked in conversation on 2026-12-14; builder check found nothing open. Awaiting the user's approval of this document.

## Intent

Today a reply appears all at once when Claude finishes it, so a long reply looks like a stall. The user wants Claude's text to appear as it is written, as in Claude Code, so the page feels alive and you can see Claude working. When the reply is complete, the finished message takes the streamed text's place with no visible jump.

## Goals

- Top-level reply text appears in the conversation as Claude writes it, formatted as Markdown while it grows.
- The finished reply replaces the draft with no jump: same place, same look, same height.
- A tab that opens, reloads or reconnects mid-reply shows the draft so far, not nothing.
- Stop, Interrupt and send, Claude exiting, or the turn ending never leave a draft behind.

## Non-goals

- Streaming tool calls. Their input arrives as JSON fragments that aren't readable midway; a tool call still appears once complete.
- Streaming subagent replies. The CLI doesn't stream them (FINDINGS row 25), so there is nothing to show.
- Thinking text. The CLI sends it empty (FINDINGS rows 22 and 25), as now.
- A live token count. The CLI's real count arrives only at the end of each message (FINDINGS row 25); a live one would be an estimate. A separate issue if wanted.
- Issue #20 (a turn Claude starts by itself shows idle). FINDINGS row 25 shows its cause is elsewhere: the CLI never reports idle between the two turns. Fixed separately.

## Anti-goals

- The event log (`events.jsonl`) growing by a line per few characters, or a replay redrawing fragments.
- The finished reply visibly jumping, reflowing or flashing when it replaces the draft.
- Flicker while the draft grows (a half-written code fence turning the rest of the reply into code and back).
- A draft that stays on screen after its turn ended.

## Constraints and facts (FINDINGS row 25, CLI 2.1.339)

- `--include-partial-messages` adds `stream_event` frames: `{type:"stream_event", event, session_id, parent_tool_use_id, uuid, api_message_id}`, where `event` is a Messages API raw stream event.
- Whole `assistant` frames still arrive, one per content block, about 1 ms after the block's last delta and before its `content_block_stop`. Their `message.id` equals the stream's `api_message_id`. The joined `text_delta`s equal the block's final text.
- About 13 characters per delta, about 30 deltas a second; a short reply may arrive as a burst within a millisecond.
- A message can hold text then a tool call; the text after a tool result comes in a new message (new id).
- Interrupted mid-reply: the partial `assistant` frame still arrives with the text so far, then `result error_during_execution`. No delta follows the interrupt.
- Every session, plain or workflow, goes through `ClaudeConnection` (`server/claude/connection.ts`) and `SessionManager` (`server/sessions/manager.ts`). Conversations are loaded lazily by the page (`GET /api/sessions/:id/events`) and the page's store drops them on every `snapshot` (`web/src/store.ts`).

## Approaches

1. **The server keeps the draft and broadcasts the whole draft text** (picked by the user). The server collects text deltas per session in memory and, at most every 50 ms, broadcasts an unlogged message carrying the full draft so far. The snapshot carries every session's current draft, so a late or reconnecting tab is in step at once. Costs re-sending early text: a 5,000-character reply sends about 0.5 MB in total, fine locally and over an SSH tunnel. Every update stands alone, so nothing can get out of step.
2. **Broadcast only the new text, with its position.** Much less traffic, but a missed message or a late tab needs a resync path. More edge cases for little gain at these sizes.
3. **Log the deltas as ordinary events.** Ruled out by the anti-goals: the log grows a line per few characters and every replay redraws them.

## Design

### Shapes (`shared/types.ts`)

- `Draft = { messageId: string; index: number; text: string }`: the text block being written, by its API message id and its block index in that message.
- New server event: `{ type: 'session.draft'; sessionId: string; draft: Draft | null }`. `null` clears it.
- `Snapshot` gains `drafts: Record<string, Draft>` (session id to its current draft; sessions without one are absent).
- `assistant.text` gains an optional `messageId` (the `assistant` frame's `message.id`), so the page can tell which draft a finished text replaces. Older logged events lack it, which is fine: they are never drafts.

### Server

- **Launch:** add `--include-partial-messages` to the launch flags (`connection.ts`).
- **Reading frames:** `stream_event` frames with a `parent_tool_use_id` are ignored. For top-level ones, the connection keeps the current draft per message and block: `content_block_start` with a `text` block starts one (`messageId` from `api_message_id`, `index` from the event); `text_delta` appends to it. Every other event type is ignored (thinking, signatures, tool input, `message_delta`). `stream_event` frames never become logged events.
- **Batching:** the connection hands draft changes to the manager through a new callback (for example `onDraft(draft | null)`), and the manager broadcasts `session.draft` at most every 50 ms per session, always sending the latest text. The first delta of a draft may go out at once.
- **Clearing:** the draft is cleared (with any pending batched send cancelled, so a stale draft can't be re-sent after the fact) when: the `assistant` frame for the same message carries that block's text; `content_block_stop` for the draft's block; `turn.done`; `state: idle`; the process exits or the session is closed or removed. Clearing broadcasts `session.draft { draft: null }`, except when the clear was caused by the finished `assistant.text`: the page drops the draft itself on that event (below), so the clear message is redundant but harmless; sending it anyway is fine and simpler. Order matters: `session.draft null` goes out after the logged `assistant.text` broadcast, never before, so the page never shows neither. Any pending batched text is sent before the handover, so the draft is never more than a moment behind when it is replaced. (Claude's calls, from the builder check.) For a session whose conversation the page hasn't loaded, the page ignores the `assistant.text` and the clear message removes the draft.
- **Snapshot:** `drafts` comes from the manager's in-memory map.
- **Raw log:** `content_block_delta` frames are not written to `raw.jsonl` (about 120 lines per reply). Every other `stream_event` is, so the start and end of each block stay visible when debugging.

### Page

- **Store:** `drafts: Record<sessionId, Draft>`, set from the snapshot and from `session.draft` (`null` removes it). It is kept for every session, loaded or not, since it is small.
- **Handover:** when a `session.event` with `assistant.text` arrives whose `messageId` equals the session's draft `messageId`, the same store update drops the draft. The finished item and the draft are never both shown, and there is no frame with neither.
- **Timeline:** the draft is shown as the last row of the main conversation, rendered exactly like a finished assistant text item (same component, same spacing). The draft row and the finished row should share a stable key so the virtualizer keeps the measured height across the handover; if keys can't match, the builder must show the handover causes no visible jump.
- **Markdown while growing:** the draft is rendered through the same `Markdown` component. Before rendering, a half-written code fence is closed (an odd count of fence openers gets a closing fence appended) so the rest of the reply doesn't flash as code. Other half-written Markdown (a table before its divider row, an unfinished link) is allowed to settle as it completes.
- **Re-renders:** the server's 50 ms batching already limits updates to about 20 a second. If rendering a long draft measures slow, re-render at most once per animation frame.
- **Scrolling:** the growing row is re-measured as it grows, and stick-to-bottom (`Conversation.tsx`) follows it when the user is at the bottom. A user who scrolled up is not pulled down.
- **Turn footer:** while a draft exists, the activity line reads "Writing…" instead of "Thinking…" (Claude's call; plain words, like the rest of the footer). Priority: "Waiting for you", then "Running <tool>", then "Writing…", then "Thinking…".

## Testing

- Spike done (FINDINGS row 25).
- Translator/connection: a fake Claude emitting `stream_event` text deltas produces draft updates and no logged events; a subagent's `stream_event` produces nothing; the final `assistant` frame is logged once, with `messageId`.
- Manager: drafts are batched (several deltas within 50 ms give one broadcast with the latest text); a draft is cleared on the final text, `turn.done`, `idle` and exit, and no stale draft is sent after a clear; the snapshot carries current drafts; `content_block_delta` frames are not in `raw.jsonl`.
- Page: a draft builds a row; the matching `assistant.text` replaces it in one update with the same text; `turn.done` without a final text (or `session.draft null`) removes it; a snapshot with a draft shows it; an unclosed fence renders as a closed code block; the footer says "Writing…" while a draft exists.
- Browser check (verification charter): a real reply streams, the handover shows no jump, Stop mid-reply leaves the partial reply and no draft, and a reload mid-reply shows the draft.
- Manual-checks row for streaming on the user's live Sennit.

## Left to the builder

- Exactly where draft tracking lives (in the connection or a small module beside the translator), as long as `translateFrame` stays a pure function of one frame.
- The draft row's key scheme and how the handover keeps its measured height.
- Whether the first delta of a draft is sent at once or waits for the first 50 ms tick.
- The fence-closing helper's handling of `~~~` fences and indented fences.
