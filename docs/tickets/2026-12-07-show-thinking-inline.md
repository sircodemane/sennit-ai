---
title: Show Claude's thoughts in full, and drop the empty ones
type: qol
status: done
found: 2026-12-07, raised by the user while reading back a session log
closed: 2026-12-08, feat: show Claude's thoughts in full, drop empty ones, fold back-to-back ones
---

## Now

Every thinking block becomes a collapsed "Thinking" item that has to be clicked open (`web/src/components/Item.tsx:26-32`), including blocks with no text at all. Most have none, so a long turn is full of empty "Thinking" rows. The ones with text are hidden behind a click, though they often hold something worth reading; sometimes what Claude means to tell you comes through as a thought rather than a reply.

## Why

- The server turns every `thinking` content block into an `assistant.thinking` event, empty or not (`server/claude/translate.ts:58`).
- The timeline adds an item for each one (`web/src/timeline.ts:73-81`) and nothing filters empty text.
- Empty blocks are Claude Code's default: it asks for thinking without visible text unless the `showThinkingSummaries` setting is on. Confirmed in `spikes/stream-json/FINDINGS.md` #22: launched with `--settings '{"showThinkingSummaries":true}'`, the same turn's thinking blocks carry a short summary.

## Want

Decided with the user, 2026-12-07:

- **Drop empty thoughts in the web page only** (approach A). `web/src/timeline.ts` skips an `assistant.thinking` event whose text is empty or whitespace. Doing it at display time covers sessions already on disk, which hold the empty events. The server keeps passing them through.
- **Thoughts with text show in full**, in place between the tool rows and replies, with no click to open. They are styled differently from replies so they read as thinking.
- Subagent thinking does the same inside its group (already where `parentToolUseId` puts it).

Proposed by Claude:

- Look: muted colour, a thin left border and a small "Thought" label above the text, like this:

  ```
  │ Thought
  │ Activity line might depend on thinking events — check.
  ▸ Grep  "thinking" in activity.ts
  ```

- Render the text with the existing `Markdown` component, so `code` and lists in a thought look the same as in a reply.
- If an event with an existing id first arrives empty and later with text, it appears when the text arrives (timeline updates by id today, so handle "no item yet" for that id).

Not part of this:

- The server still passes empty thoughts through; its only change is the launch flag for the summaries setting (see Notes). Approach B, also dropping them in `translate.ts`, was considered and rejected: old sessions need the web filter anyway, so it would be two places doing one job.
- The "Thinking…" activity line is unaffected: it is derived from tool calls and state, not thinking events (`web/src/activity.ts:31`, `server/sessions/manager.ts:358`).

## Evidence

Thinking blocks in the five most recent Claude Code transcripts for this project (`~/.claude/projects/d--projects-sennit/*.jsonl`): 397 empty, 107 with text, median length of those 190 characters. So about four in five are empty, and the rest are a sentence or two.

## Test first

- `web/src/timeline.test.ts`: an empty and a whitespace-only `assistant.thinking` add no item; one with text adds a `thinking` item; an id that arrives empty and then with text ends with one item holding the text.
- `web/src/components/Conversation.test.tsx`: replace "collapses thinking until opened" (line 185) with "shows thinking text without a click", checking the "Thought" label is shown.

## Notes

- **Decided by the user, 2026-12-07: thinking summaries are a per-person setting, off by default.** Off, Sennit launches Claude as today, and the few thoughts that carry text show after the empty ones are filtered. On, Sennit launches with `--settings '{"showThinkingSummaries":true}'` (`server/claude/connection.ts:128-132`), and most thoughts carry text. A Settings checkbox; new sessions pick it up (a running one keeps how it was launched).
- **Decided by the user, 2026-12-07: back-to-back thoughts fold into one bubble.** Thoughts with nothing between them (no tool row, reply or other item) show as one "Thought" bubble, their texts in order, separated by a blank line. Applies whether the setting is on or off. Empty thoughts are dropped before folding, so an empty one between two real ones doesn't split them.

- The `.thinking` and `.thinkingText` classes in `web/src/components/Item.module.css` are also used by the collapsed "Skill text" item (`Item.tsx:39-41`). Give the skill item its own class names, or a shared collapsible one, so restyling thoughts doesn't change it.
- UI change: check it in a browser (screenshot harness, see project memory), not only jsdom.
- **Verified in the app by the user, 2026-12-08:** with the setting on, a new session's thought arrived with text (418 characters) and showed in Sennit. Before that, all 6 of the session's thoughts were empty and stayed hidden, as intended.
