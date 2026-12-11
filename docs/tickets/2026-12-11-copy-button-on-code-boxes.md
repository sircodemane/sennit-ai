---
title: Code boxes have no Copy button, so copying a command or snippet means hand-selecting it
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/15
found: 2026-12-11, the user asked for it
---

## Now

Code in the conversation can only be copied by selecting it with the mouse. Long blocks scroll inside their box, so selecting all of one is fiddly, and it's easy to miss the first or last character. Sennit has no copy-to-clipboard anywhere yet.

## Want

A Copy button on each code box. It copies the box's whole text, exactly as shown (no line numbers, no highlighting markup), and confirms briefly ("Copied") in place. It sits in the box's top-right corner and stays quiet until the box is hovered or focused, so it doesn't add noise to every block. Reachable by keyboard.

## Notes

- Main target: fenced code blocks in assistant text (`web/src/components/Markdown.tsx`, through a `pre` override in `components`). rehype-highlight wraps tokens in spans, so take the text from the rendered element's `textContent` (or the code node's raw value), not from the children.
- Other `<pre>` boxes to decide with the user, the same button or not:
  - Tool results (`ActionRow.tsx`). When the result is cut to its first lines, Copy should copy the whole result, not the shown part.
  - Answered cards (`ClosedDecision.tsx`) and the full input on decision cards (`DecisionCard.tsx` raw input).
  - Task output (`TaskTray.tsx`, `feature/TaskPanel.tsx`).
  - Probably not the clamped command preview on inbox cards: it's a preview, and the card opens to the full command.
- Make it one shared component (a `CopyButton`, or a `CodeBox` that owns the `<pre>` and the button) so every box gets the same look and behaviour.
- `navigator.clipboard.writeText` needs a secure context. `localhost` and `127.0.0.1` count, which covers the usual set-up and the SSH tunnel (`2026-12-11-drive-a-remote-sennit.md`). Opened by a LAN address over plain http it's undefined: fall back to a hidden textarea and `document.execCommand('copy')`, or show the button only where copying works. Never fail silently; say "Couldn't copy" if both fail.
- Test: clicking copies the full text (including the cut part of a long tool result) and shows the confirmation. Check the look in a browser (memory: UI needs a browser check), light and dark, on a block that scrolls sideways: the button must not scroll away with the code.
