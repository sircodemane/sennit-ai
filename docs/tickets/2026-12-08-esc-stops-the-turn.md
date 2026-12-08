---
title: Esc in the message box stops the turn, as in Claude Code
type: qol
status: done
found: 2026-12-08, raised by the user
closed: 2026-12-08, feat: Esc in the message box stops the turn
---

## Now

Stopping a turn needs a click on Stop (`web/src/components/Composer.tsx:200-204`). In Claude Code's CLI, Esc does it.

## Want

The user, 2026-12-08: Esc works as a shortcut for Stop, the same as the CLI.

Proposed by Claude:

- Esc stops the turn when the message box has focus and Stop is showing (the session is `working` or `needs_you`). It does exactly what clicking Stop does (`stop()`, `Composer.tsx:135`), including the disabled-while-stopping guard, so a held or repeated Esc sends one interrupt.
- Only from the message box, not the whole page: elsewhere Esc already means "close this" (the ⋯ menus, the delete confirmation), and the box is where focus sits while you work.
- With no turn running, Esc does nothing in the box. It doesn't clear the text.
- Not during an IME composition (Esc cancels the composition there), the same guard as Enter.
- Stop's tooltip says "Stop (Esc)".

## Test first

In `web/src/components/Composer.test.tsx`: with the session `working`, Esc in the box posts `/api/sessions/:id/interrupt` once; with it `idle`, Esc posts nothing and leaves the text.

## Notes

- Claude Code's double-Esc (rewind to an earlier message) is not part of this.
- `drop-send-menu` removes the ⋯ send menu whose own Esc handler (`Composer.tsx:63`) closes it; do that ticket first so there is one Esc handler in the box.
- **Verified in the app by the user, 2026-12-08:** Esc stopped a running 10-second foreground command partway through, and Claude got it as "stopped while running".
