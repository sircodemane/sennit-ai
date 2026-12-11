---
title: Add a project from another machine's Sennit and drive it from this one
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/16
found: 2026-12-11, the user asked for it; a manual SSH tunnel was tried and works
---

## Now

The user works on two machines on one home network (one Linux, one Windows, both with SSH) and wants to drive one machine's Sennit from the other. Today that works by hand, with no code changes (README, "Use Sennit from another machine"): the remote Sennit runs with `--port 7374 --no-open`, the local machine opens `ssh -N -L 7374:127.0.0.1:7374 host`, reads the token from the remote's `server.json` over SSH, and opens the remote's page in its own browser tab. The user wraps this in a personal script that holds the tunnel while it runs and closes it on Ctrl+C. Two tabs, one per machine, is acceptable for now.

## Want

To be designed with the user before building. The user's picture: in Add project, next to Browse, a **Remote** button. Enter the remote, click Connect, a handshake happens, and you pick from the projects the remote Sennit already has. The project then sits in the local sidebar and is driven from here. The remote stays the source of truth: its sessions, store, clones and Claude processes stay there, and the local Sennit only talks to its API. Closing the local Sennit stops nothing on the remote.

## Notes

- **The overview spec lists "team or multi-machine use" as a non-goal** (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, also part 1's non-goals). This ticket reopens it on purpose; update the spec once the design is agreed.
- **Approach recommended in the conversation (not yet decided): ride on SSH.** The local Sennit runs the system `ssh` (so the user's keys, agent, `known_hosts` and `~/.ssh/config` all work), reads the remote's port and token over that connection, opens a tunnel to the remote's loopback port, and proxies the remote project's API and live updates through its own server, setting Host and `x-sennit-token` itself. The remote's security (`server/http/security.ts`: 127.0.0.1 bind, Host pinned to `localhost:<port>`, token header) stays as it is, and the token never reaches the local page. The user enters an SSH destination, not a port.
  - Rejected: Sennit's own LAN listener with key-pair login and TLS. No SSH server needed, but Sennit would own crypto and a new network-facing way into a process that runs commands.
  - Rejected: an in-process SSH library (`ssh2`). No child process, but it would have to reimplement config, agent and `known_hosts` handling, and getting those wrong is a security bug.
- **Things the manual setup ran into, which the built-in one must handle:**
  - Windows' SSH server starts commands in cmd, so `cat ~/.sennit/server.json` fails there. The handshake needs an OS-neutral command on the remote, for example `sennit remote-info`, printing port and token as JSON.
  - A tunnel that is up and one that is stuck look the same (`ssh -N` prints nothing). Show connection state, reconnect after drops (`ServerAliveInterval`, `ExitOnForwardFailure`), and say plainly when the remote is gone.
  - The remote's token changes on every restart, so the local side re-reads it on reconnect rather than storing it.
  - The remote Sennit must outlive the SSH login that started it. Whether Sennit helps with that (a service, a `--detach`) or leaves it to the user is open.
  - The `ssh` child process must be killed with Sennit, on Windows too (`2026-12-07-child-process-outlives-sennit-windows.md`, `server/claude/kill-tree.ts`).
- Things to decide:
  - How remote projects look in the sidebar next to local ones, and whether the remote's Needs-you items and notifications land in the local inbox.
  - What actions mean on a remote project: Browse for a folder, opening files, and a future built-in terminal (`2026-12-10-built-in-terminal.md`) all act on the remote machine.
  - Version skew: what happens when the two Sennits run different versions of the API.
- Security: SSH access already lets the user read the remote's token, so the handshake grants nothing new. Say so in the design.
