---
status: active
decided-by: user
summary: Everything specific to Claude Code lives in one agent-connection layer, and nothing above it sees a raw Claude message, so another harness could be added later.
terms: Agent connection, Claude adapter, Connection, Normalized event
---

# One agent-connection layer holds everything Claude-specific

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Harnesses, and the control-protocol consequence in § How Sennit talks to agents) and the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Architecture and § Constraints). In code this is `server/claude/`.

Decision: Sennit supports Claude Code only, but launching, the control protocol, translating messages to normalized events and answering decisions all sit behind one agent-connection interface that any harness could implement: start or resume a session, send a message, a stream of normalized events, and decisions that wait for an answer. Nothing outside the layer sees a raw Claude message. Messages the layer does not recognize are kept in the raw log and ignored by the interface.

Why: the control protocol is undocumented (both specs say so), so keeping all of it in one place limits what a change can break. Derived, not stated: it may change with a Claude Code release. The same boundary keeps the door open to other harnesses (the overview lists Codex as a possibility) without rewriting the interface or the session code. The cost is a translation step and an interface designed before a second harness exists.
