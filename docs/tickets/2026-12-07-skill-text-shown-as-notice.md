---
title: A loaded skill's whole text is shown as a yellow INFO notice
type: bug
status: open
found: 2026-12-07, raised by the user (Claude loaded superpowers:systematic-debugging)
---

## What happens

When Claude runs a skill with its Skill tool, the conversation shows the skill's entire file (about 9,500 characters for systematic-debugging, starting "Base directory for this skill: …") as an INFO notice in a yellow box.

## Why

- The CLI sends the skill's text as a `user` frame flagged `isSynthetic`, right after the Skill tool's result.
- `server/claude/translate.ts:85-92` turns every `isSynthetic` or `isReplay` user frame into an `info` notice carrying its whole text. That rule was written for slash-command output (it strips `<local-command-stdout>`), and the skill body falls into it.
- Every notice is drawn with the warning colours, whatever its level (`.notice`, `web/src/styles.css:424-428`), so even `info` looks like a warning.

## Want

Loading a skill shows as one quiet line, for example "Loaded skill superpowers:systematic-debugging", attached to the Skill tool call it belongs to. The skill's text is available behind a click (collapsed by default), not drawn in full. Slash-command output keeps showing as it does now.

## Evidence

Session 2634b563, raw.jsonl:

- 18:28:33.075: `user` frame with the Skill `tool_result` "Launching skill: superpowers:systematic-debugging" and `tool_use_result: {"success": true, "commandName": "superpowers:systematic-debugging"}`.
- 18:28:33.076: `user` frame, `isSynthetic: true`, `parent_tool_use_id: null`, one text block of 9,519 characters (the SKILL.md with its base directory). It became events.jsonl seq 785, a `notice` of level `info`.

## Test first

In `server/claude/translate.test.ts`: a synthetic user frame that follows a Skill tool result (the frames above, trimmed) does not become a notice with the skill's text; it becomes a short event naming the skill (or is attached to the Skill call). A synthetic frame with `<local-command-stdout>` still becomes a notice, as the existing test at line 63 expects.

## Notes

- Telling them apart: the skill body comes right after a tool result whose `tool_use_result.commandName` names the skill, and starts with "Base directory for this skill:". The first is the sturdier signal; translateFrame handles one frame at a time, so it needs to remember the last Skill result per connection.
- Check what a skill started by the user with a slash command (`/r16-push`) sends: there is no Skill tool call then, so it needs its own signal.
- The notice colours are a separate small fix: `info` should look neutral and keep yellow for `warning`. Worth doing with this, since it is what made the dump look alarming.
