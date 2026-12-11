---
title: The machine sleeps in the middle of a running turn, so the turn fails and a remote connection drops
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/18
found: 2026-12-11, the user asked whether a remote Sennit stays awake when its machine is locked
---

## Now

Sennit does nothing to keep the machine awake. The OS sleeps on its idle timer, which counts only local keyboard and mouse input and explicit keep-awake requests; Sennit's own work (Claude processes streaming, a remote user driving it through an SSH tunnel) counts as idle. On the user's Windows desktop (Balanced plan, sleep after 1 hour plugged in, S3 standby, so the network goes offline) that means:

- A long autonomous turn or feature run that outlasts the idle timeout is frozen mid-turn. Its API connection most likely times out before the machine wakes, so the turn fails.
- Someone driving the Sennit from another machine (README, "Use Sennit from another machine"; `2026-12-11-drive-a-remote-sennit.md`) loses the tunnel an hour after anyone last touched the remote machine, even while working through it.

Locking the screen is not the problem; sleep is.

## Want

To be designed with the user before building. The core: while Sennit has work running (a turn in progress, a feature stage running), it asks the OS not to idle-sleep, and lets go as soon as nothing is running. It never stops the display from turning off, and never blocks a sleep the user asks for (closing the lid, Start > Sleep).

## Notes

- A setting, per person, following the auto/ask/off gate pattern (memory: shared, gated automation). Likely values: off; while work is running; always while Sennit is open (for a machine used as a remote, where nothing may be running but someone may connect at any moment). Which values, and the default, are to decide.
- How, per platform, without a native dependency that needs a compiler (the overview's rule):
  - Windows: `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`. Node has no binding for it. A child `powershell` that calls it through `Add-Type` and stays alive works without a native module; kill it to let go, and kill it with Sennit (`server/claude/kill-tree.ts`, `2026-12-07-child-process-outlives-sennit-windows.md`).
  - macOS: `caffeinate -i -w <sennit pid>`.
  - Linux: `systemd-inhibit --what=idle --why=... sleep infinity`, where systemd is present; say so plainly where it is not.
- Show it: when Sennit is holding the machine awake, say so somewhere visible (and why), so a laptop that never sleeps isn't a mystery.
- Out of scope: waking a sleeping machine (Wake-on-LAN). That belongs to the remote ticket, if anywhere.
- Check after building: an elevated `powercfg /requests` on Windows lists the request while a turn runs and not after.
