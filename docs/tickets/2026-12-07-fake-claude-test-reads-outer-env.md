---
title: A fake-claude test fails when the suite runs inside Sennit
type: bug
status: done
found: 2026-12-07, running npm test from a session in Sennit
closed: 2026-12-07, branch fix/fake-claude-test-env
---

## What happens

`test/fake-claude/fake-claude.test.ts > plays hello.json` fails when `npm test` runs from a Claude session that Sennit started. It passes from a plain terminal.

## Why

The test expects the fake's environment to have no `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` (line 57). Sennit sets that variable to `1` for the Claude it launches, and the shell commands that Claude runs inherit it. The test's `run` passes the outer environment through.

## Want

The fake-claude tests don't depend on the environment they run in. Clear `CLAUDECODE` and `CLAUDE_CODE_*` in the test's `run`, the same way `spikes/stream-json/probe2.mjs` does. Now that Sennit is the daily driver, most test runs happen inside it.

## Fix

The test's `run` starts from the outer environment without `CLAUDECODE` and `CLAUDE_CODE_*`. The full suite passes inside Sennit with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` set.
