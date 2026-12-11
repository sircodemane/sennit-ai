---
title: Rerun the manual check "stdin EOF while a card is open"
type: check
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/1
found: 2026-12-07, Windows manual check run
---

## What happens

On the 2026-12-07 run the card was still there after the restart and could be answered.

## Why

The first Sennit never stopped. Open cards live only in memory (`server/sessions/inbox.ts`), the page replaces its cards with the server's on connect (`web/src/store.ts:47`), and an answer must reach the Claude process that asked. With a card open the session counts as working (`server/sessions/manager.ts:312`), so the first Ctrl+C only prints "N sessions are working; press Ctrl+C again" (`server/cli.ts:101`), and starting `sennit` again prints "Sennit is already running at …" and opens the old instance.

## Want

The check rerun: confirm "Sennit is stopping." is printed and the process is gone before restarting; after the restart the card's place reads "Answered or withdrawn" and the push did not run. The check's wording in `docs/manual-checks.md` now says this.

## Evidence

- Confirmed by the user, 2026-12-07: they saw the Ctrl+C warning, and the next start printed "Sennit is already running".
- Session 35536210 fits: a Write gate card opened 21:33:08Z was answered at 22:55:47Z with no `session.exited` in between.
