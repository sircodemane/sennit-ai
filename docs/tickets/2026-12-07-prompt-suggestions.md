---
title: Offer Claude's suggested next message in the message box
type: feature
status: done
found: 2026-12-07, raised by the user (the CLI shows a muted suggested reply after a turn)
closed: 2026-12-08, feat: offer Claude's suggested next message, behind a setting
---

## Now

After some turns, Claude Code's CLI shows a predicted next message in muted text in its input; Tab or → fills it in for real. Sennit has nothing like it: it doesn't ask Claude for suggestions, so none arrive.

## Why

It is not CLI-only. With `--prompt-suggestions`, Claude sends a `prompt_suggestion` frame after a turn (`spikes/stream-json/FINDINGS.md` #23):

```json
{"type":"prompt_suggestion","suggestion":"open the probe-skill SKILL.md","uuid":"…","session_id":"…"}
```

It arrives about 0.6 s after `result`, and not after every turn (the CLI has its own back-off rules). Sennit's launch flags don't include it (`server/claude/connection.ts:128-132`), and `server/claude/translate.ts` has no case for the frame.

## Want

To be designed with the user before building. A starting proposal from Claude:

- Launch with `--prompt-suggestions`; translate the frame into a new event (for example `suggestion` with `text`), kept in the session's log like other events.
- When the session is idle and the message box is empty, show the latest suggestion as muted placeholder text in the box. Tab or → (with the caret at the end) puts it in the box as real text to edit or send. Typing anything else hides it.
- A suggestion goes stale when a new turn starts or a message is sent; it is never sent on its own.

## Notes

Questions for the user:

- **Decided by the user, 2026-12-07: a per-person setting, off by default.** Each suggestion is an extra small model call on the user's account. A Settings checkbox; new sessions launch with `--prompt-suggestions` only when it is on.
- Does → conflict with anything in the message box? Up and Down already cycle sent messages (`2026-12-07-message-history.md`).
- `set_prompt_suggestions_paused` (a control request, untested) could turn them off per session without a restart.
- **Changed by the user, 2026-12-08, after using it:** only → takes the suggestion. Tab moves focus as it does anywhere else, so tabbing through the page never fills the box.
- **Verified in the app by the user, 2026-12-08:** a suggestion appeared in the message box after a turn.
