---
title: A turn Claude starts on its own shows no Thinking status until text arrives
type: bug
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/20
found: 2026-12-11, the user: when a background agent finished, the session looked stale (no "Thinking…") until the reply appeared
---

## What happens

When a background agent (an `Agent` call with `run_in_background`) finishes, the CLI starts a new turn by itself to hand its report to Claude. During that turn the session shows idle: no "Thinking…" in the sidebar or the turn footer, until the reply's text arrives. It looks as though Sennit has stalled.

## Where

A session is `working` only from the CLI's `session_state_changed` frame (`server/claude/translate.ts:113`, `server/sessions/state.ts:14`, tracked in `server/claude/connection.ts` `trackTurn`). Suspected, not confirmed: a turn the CLI starts itself (task notification, likely also scheduled wakeups) doesn't send `running`, or sends it late.

## Want

1. Confirm with a probe in `spikes/stream-json/`: start a background agent, let it finish, and log every frame from its completion to the next `result`. Note what arrives and when.
2. A self-started turn shows as working from its first frame. For example, a turn frame arriving while the session is idle counts as running until the next idle or `result`.
