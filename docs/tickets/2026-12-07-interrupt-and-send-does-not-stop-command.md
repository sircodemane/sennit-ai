---
title: Interrupt and send does not stop a running command
type: bug
status: open
found: 2026-12-07, manual check #9
---

## What happens

⋯ → Interrupt and send while a foreground command runs. The message is queued, the command runs to the end, then the turn ends and the message runs as a new turn.

## Why

Sennit sends the message with `priority:"now"` (`server/claude/connection.ts:300`). On 2.1.337, `now` cancels a *pending* hook or permission prompt (a `control_cancel_request`; the tool is rejected before it runs), but does not kill a tool that is already running. It only ends the turn after that tool finishes. The spike (logs/p2-midturn.jsonl) sent `now` while the gate hook was still pending, so FINDINGS #9 read "cancels the in-flight tool" from a case where nothing had started.

## Want

Interrupt and send sends the interrupt first, then the message, so a running command stops.

## Evidence

- The failure: session 2634b563, raw.jsonl around 16:02.
- The fix works: `control_request {subtype:"interrupt"}` killed a running foreground command 11 ms after it was sent (same session, 15:52:31, the Stop button).

## Test first

On a branch: Interrupt and send while a tool runs sends `interrupt` before the message.

## Notes

Also correct FINDINGS #9, and note that the spike's #6 test never interrupted a running foreground command (its sleep was blocked, then backgrounded); the manual run on 2026-12-07 covers it.
