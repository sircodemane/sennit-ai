---
title: A PowerShell statement that is just a quoted string with a variable makes the whole command unreadable to the gate
type: bug
status: done
found: 2026-12-08, gate cards during the SQLite store branch
closed: 2026-12-09, fix(gates): a PowerShell statement that is a quoted string runs nothing
---

## What happens

An agent ran this PowerShell command:

```
Set-Location D:/projects/sennit/.claude/worktrees/sqlite-store; npx vitest run server/app.test.ts server/cli.test.ts 2>&1 | Select-Object -Last 8; node server/cli.ts import-check D:/projects/sennit/.claude/worktrees/sqlite-store/nope-xyz; "exit=$LASTEXITCODE"; npx tsc --noEmit -p tsconfig.json; "tsc=$LASTEXITCODE"
```

It runs no git command, yet it raised a gate card "Ask before git reset --hard". Every part parses cleanly except `"exit=$LASTEXITCODE"`, which `splitPowerShell` reports as `opaque`, so the whole command is unreadable. An unreadable command asks under every ask rule (see `2026-12-08-unclear-gate-card-names-wrong-rule.md`). Agents end PowerShell commands with `"exit=$LASTEXITCODE"` often, so this happens a lot.

## Why

`server/gates/split-powershell.ts:394-397`: when a statement's first word expands, it counts as an expression only if it starts with `$`, `(` or `@`. A double-quoted string falls through to `raise(out, 'opaque') // program to run is unknown`. In PowerShell a statement that starts with a quoted string is an expression that prints the string; it runs something only when prefixed with `&` or `.` (that case is `call` and is correct as it is).

## Want

- An unprefixed double-quoted string at the start of a statement is an expression: no command, and nothing raised for a plain variable like `$LASTEXITCODE` or `${env:PATH}` inside it.
- A string holding a subexpression `$(...)` does run code. Parse what is inside, as `$(...)` is handled elsewhere, or at least raise `partial`, never silently allow it.
- `& "$tool" args` and `. "$script"` stay opaque.

## Test first

In `server/gates/split-powershell.test.ts`:
- `"exit=$LASTEXITCODE"` → no commands, unclear `no`.
- `npx tsc --noEmit; "tsc=$LASTEXITCODE"` → one command `npx tsc --noEmit`, unclear `no`.
- `"$(git push)"` → reports `git push` (or at least `partial`).
- `& "$tool" x` → still `opaque`.

In `server/gates/engine.test.ts`: the command above with the starter rules → `allow`.
