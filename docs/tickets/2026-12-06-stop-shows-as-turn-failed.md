---
title: A stop you asked for shows as "Turn failed"
type: bug
status: done
found: 2026-12-06, manual check #6 (Interrupt)
closed: 2026-12-07, branch fix/stop-and-interrupt
---

## What happens

Press Stop during a turn and the conversation shows "Turn failed: error_during_execution" in error red.

## Why

The CLI ends an interrupted turn with `result/error_during_execution` (FINDINGS #6). `web/src/components/Item.tsx:28` renders every turn that did not end ok as a failure, and can't tell a stop the user asked for from a real error.

## Want

A turn ended by Stop (or ⋯ → Interrupt and send) shows as stopped, in neutral text, not as failed. A real error keeps "Turn failed".

## Notes

The server knows it sent the interrupt, so it can mark the turn end as stopped instead of the page guessing from the error text. Test first, on a branch.

## Fix

The connection marks a turn end `stopped` when Sennit interrupted that turn (Stop, or Interrupt and send) and Claude ended it with an error. The conversation shows "Stopped after 12s" in the neutral turn-end style. A real error later still shows "Turn failed". The connection decides whether a turn is running from Claude's state events alone. A turn end isn't enough, because a queued message's turn follows it with no idle in between.
