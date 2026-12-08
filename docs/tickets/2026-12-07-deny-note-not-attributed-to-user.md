---
title: Claude can't tell that a deny note came from the user
type: bug
status: done
found: 2026-12-07, manual check #5, again in a Write gate test
closed: 2026-12-07, branch fix/deny-note-attribution
---

## What happens

Deny with a note, and Claude gets a tool result that is only the note, marked as an error. It reads as tool failure output, so Claude gets confused and might try another way to do what was just denied.

## Why

`server/claude/connection.ts:320` sends the note as the whole deny message (`answer.message || DEFAULT_DENY`). Only the default text ("The user denied this in Sennit.") says who denied it. The CLI records `user_reject` in `tool_result_meta`, which Claude did not see here.

## Want

A deny with a note says that the user denied the call, then quotes the note. A deny without a note stays as it is.

## Evidence

Claude session 38bac6b1, raw.jsonl 20:15:20Z.

## Test first

On a branch. `server/sessions/manager.test.ts:397` expects the bare note and will need updating.

## Fix

A deny with a note now sends Claude "The user denied this in Sennit, with this note:", a blank line, then the note. A deny without a note still sends "The user denied this in Sennit." The decision log keeps the note exactly as the user wrote it, so the closed card shows only the note. Not yet checked against the real Claude: deny with a note in a live session and see whether Claude takes it as the user's instruction.
