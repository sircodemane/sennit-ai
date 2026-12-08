---
title: Manual checks against the real Claude on Windows
type: check
status: done
found: 2026-12-06, release checklist in docs/manual-checks.md
closed: 2026-12-07, run recorded in docs/manual-runs/2026-12-07-windows.md
---

## What happens

Run every check in `docs/manual-checks.md` on Windows against the real Claude Code.

## Want

Every check run, and each failure filed as its own ticket.

## Evidence

Finished 2026-12-07 on Claude Code 2.1.337. The ticked copy with the user's notes is `docs/manual-runs/2026-12-07-windows.md`. Outcomes:

- #5 passed, but see `2026-12-07-deny-note-not-attributed-to-user.md`.
- #6 and #7 passed on the rerun with a foreground wait (confirmed in the raw log).
- #9 failed, though it is ticked in the run file: `2026-12-07-interrupt-and-send-does-not-stop-command.md`.
- #15: no notice appeared; the trigger is still not reproduced.
- #16: version and the too-old warning pass; no account shown: `2026-12-07-settings-does-not-show-account.md`.
- "stdin EOF while a card is open" is not a valid pass: `2026-12-07-rerun-stdin-eof-check.md`.
- Claude binary: can't pass as written: `2026-12-07-settings-does-not-show-claude-path.md`.
- Child processes die: failed: `2026-12-07-child-process-outlives-sennit-windows.md`.
