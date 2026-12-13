---
status: active
decided-by: user
summary: An allow rule means Sennit has no opinion; a gate never approves a call on its own.
terms: Gate action, Tool gate, Gate rule
---

# Allow means no opinion

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Rules" and "How a call is gated"). The code is the `allow` branch of the gate reply in `server/claude/connection.ts`, which returns an empty reply.

Decision: of the three gate actions, allow does not approve anything. It means Sennit stays out of the way, and the call goes on to the person's own Claude Code permission rules and prompts exactly as it would without Sennit. Only ask and block change what happens to a call.

Why: approving a call from the gate would skip the person's own permission prompts and deny rules, which Sennit must never loosen. The cost is that an allow rule cannot save anyone a prompt: it only stops a looser or broader rule from asking, and it loses to any stricter rule that matches.
