---
title: A child process outlives Sennit on Windows
type: bug
status: done
found: 2026-12-07, manual check "Child processes die"
closed: 2026-12-08, fix: kill a session's whole process tree with a Windows job object
---

## What happens

A background Bash `sleep 300` was running (PID 27092), Sennit (started with node in Git Bash) was stopped with Ctrl+C and printed "Sennit is stopping.", and the `sleep` kept running. Its parent (17648) no longer existed.

## Why

Cause not confirmed; both could apply, and the switchboard result (see Evidence) makes B more plausible than first thought.

- A: Claude exited within 3 s, so nothing killed what it left behind.
- B: `killTree` ran, but `taskkill /T` follows parent links and Git Bash had broken the chain. 17648 was only seen missing after the stop.

Path: the signal arrived, so shutdown reaches `conn.stop()` (`server/sessions/manager.ts:301`). `stop()` closes stdin and calls `killTree` only if Claude is still running after 3 s (`server/claude/connection.ts:339`).

Probably also affected: deleting a session (`manager.ts:243`), and anything else that goes through `stop()`. A force-killed or crashed server never runs `stop()` at all.

## Cause (confirmed 2026-12-08, spikes/job-object/FINDINGS.md)

Both A and B applied. libuv's own job has SILENT_BREAKAWAY_OK, so what a child starts is outside it, and Git Bash breaks the parent chain that `taskkill /T` follows. Fix: each Claude gets its own kill-on-close Job Object (nothing set to break away), closed when Claude exits or on `stop()`; a crash or `taskkill /F` of the server closes those handles, which kills them too. On macOS and Linux the group is also killed once Claude has gone.

## Want

Nothing a session started survives that session being stopped.

## Evidence

- Not reproduced with PowerShell, 2026-12-07 11:21: a background PowerShell `Start-Sleep 300` (chain `claude.exe` → `cmd.exe` → `powershell.exe`, Sennit started with `npm run sennit` from Git Bash) died when Sennit was quit; all four processes down to the server were gone. One run; quit with Ctrl+C, as in the failing case. This differs from the failing case in the shell Claude used, and in how Sennit was started (`npm run sennit`, not `node` directly). Kept open for more testing (user, 2026-12-07); the job object spike (2026-12-08) settled it: a real `claude.exe` with `nohup sleep &` reproduced the bug and the job fixed it.
- No job for the Sennit server itself: a job's members cannot leave it, so it would capture the browser Sennit opens (`rundll32` and whatever it starts) and kill it when Sennit stops. Per-session jobs already cover a server crash, since the OS closes the server's job handles when it dies.
- Seen before without Sennit: the switchboard project tested this on 2026-11-28 (its memory note `no-schema-edits-with-app-open.md`, also `.claude/director.md`). Killing the shell of a Bash-tool (Git Bash) background dev server left bash → bash → npm node → cmd → vite node alive and the port still serving; the same server started with the PowerShell tool died as a whole tree. So Git Bash is the leading suspect. Sennit would still need to handle it, since sessions use the Bash tool on Windows.

## Test first

On a branch: fake Claude starts a long-running grandchild, exits promptly when stdin closes, and the grandchild must be gone after `stop()`. `kill-tree.test.ts` only covers a live root and plain Node processes.

## Notes

Likely fix: a Windows Job Object that kills its processes on close (needs a native add-on or helper; decide before building). First confirm it catches a `sleep` started through Git Bash. `taskkill` after Claude has exited is too late.
