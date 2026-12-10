---
title: A gate card for a command Sennit couldn't read names an unrelated rule
type: bug
status: done
found: 2026-12-08, gate cards during the SQLite store branch
closed: 2026-12-09, fix(gates): an unclear gate card says so and names no single rule
---

## What happens

When the gate can't fully read a shell command, it asks, which is right. But the card says "Ask before git reset --hard" (or whichever ask rule comes first in the person's list) even when the command has nothing to do with git. Nothing on the card says the command couldn't be read. It looks like an agent tried to run `git reset --hard`.

Seen with a vitest/tsc PowerShell command (`2026-12-08-ps-quoted-string-reads-as-opaque.md`) and with agent commits such as `git commit -m "$(cat <<'EOF' … EOF)"`, where the `$(...)` makes the arguments dynamic.

## Why

- `server/gates/engine.ts:96-101`: an `opaque` parse makes every ask rule a candidate whatever program it names. A `partial` parse, or dynamic arguments, makes every rule for that program a candidate. They all tie, and `evaluateGate` keeps the first (`engine.ts:117-123`), so the label is whatever rule sits first in the list.
- The verdict carries `unclear: true`. `server/claude/connection.ts:606-617` adds the "couldn't fully read" text only to the reason sent to Claude.
- `web/src/components/DecisionCard.tsx:267` titles the card `Ask before <pattern>`, and lines 238-243 show "Your gate: <rule>", with no sign that the match was unclear.

## Want

- An unclear ask reads as such on the card, e.g. "Sennit couldn't fully read this command" as the title. Name the rule(s) only as "it may run something your gates ask about", never as if the command matched.
- For an `opaque` parse no rule really matched, so don't name one. For a `partial` parse or dynamic arguments where the program is known (git), say which program, e.g. "Sennit couldn't fully read this git command", and list the git rules it might hit.
- The decision record keeps `unclear` (and the candidate rules), so the inbox and the feature tool cards can show it too.

## Test first

- `engine.test.ts`: an opaque command under the starter rules returns `unclear: true` and no single `rule`, or a list of candidates (whichever shape is chosen).
- `DecisionCard` test: a gate decision marked unclear renders "couldn't fully read", not "Ask before git reset --hard".

## Notes

Related: `2026-12-08-gate-pattern-matches-subcommand-words.md`.
