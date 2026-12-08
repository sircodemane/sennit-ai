---
title: Single newlines are drawn as spaces in Claude's text
type: qol
status: done
found: 2026-12-07, raised by the user during the manual checks
closed: 2026-12-07, 6f182e4
---

## Now

CommonMark draws a single newline as a space. Claude's insight block has no blank lines, so the header, the text and the closing divider are drawn as one run-on paragraph. `web/src/components/Markdown.tsx` uses `react-markdown` with only `remark-gfm`, which follows CommonMark exactly.

Why it matters: Claude writes for the terminal, where every newline is a line break. Any text that relies on that (dividers, lines without a blank line between them) looks different in Sennit than in Claude Code.

## Want

A single newline in assistant text is a line break, as in the terminal.

## Evidence

Session 2634b563, events.jsonl seq 642, 18:09:05Z.

## Test first

Test message (exact source; the outer `~~~` fence is not part of it):

~~~text
`★ Insight ─────────────────────────────────────`
`/clear` removes the conversation history, not what's saved on disk. Memory notes, `.remember/` logs and uncommitted edits all survive it, so anything you want a later session to know should be in one of those.
`─────────────────────────────────────────────────`
~~~

Expected: three separate lines (header, text, closing divider), with the text wrapping as needed.

## Notes

Likely fix: add `remark-breaks` to `remarkPlugins`. Check that code blocks, lists and tables still render. `remark-breaks` is not installed yet.
