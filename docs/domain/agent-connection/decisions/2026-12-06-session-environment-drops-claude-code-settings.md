---
status: active
decided-by: user
summary: A session inherits the person's environment minus the settings of the Claude Code session that started Sennit, except a pass-through list of settings people set on purpose.
terms: Pass-through list, Headless session
---

# A session's environment drops Claude Code's own session settings

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Architecture, "The Claude adapter", Environment). The list lives in `server/claude/connection.ts` (`PASS_THROUGH_ENV`, `childEnv`).

Decision: a session inherits the person's environment, except every Claude Code setting that describes the Claude Code session that started Sennit (its session id, messaging socket, entrypoint). A named pass-through list of settings people set on purpose (cloud provider, login token, shell, output limits) is kept. Any Claude Code setting not on the list is dropped, including ones added in future versions.

Why: a Sennit started from inside Claude Code would otherwise hand its sessions that session's identity. Dropping by default means a setting Claude Code adds later never leaks; the cost is that a colleague's deliberate setting goes missing until its name is added to the list.
