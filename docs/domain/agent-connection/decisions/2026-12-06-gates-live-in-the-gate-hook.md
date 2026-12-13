---
status: active
decided-by: user
summary: Gates are enforced in a hook Claude Code calls before every tool call, not in permission prompts, because prompts never fire for allowed calls or in auto mode.
terms: Gate hook, Decision, Permission mode, Control protocol
---

# Gates live in the gate hook, not in permission prompts

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § How Sennit talks to agents, "Consequences") and the spike findings (`spikes/stream-json/FINDINGS.md`, checks 4, 5 and 17). The hook is registered in `server/claude/connection.ts`.

Decision: Sennit registers a hook at start-up that Claude Code calls before every tool call, including calls the person's own settings already allow and calls made inside subagents. Gates are decided there. A gate that must ask first answers the hook with "ask", which turns the call into an ordinary permission prompt, so one decision card covers permission prompts, gate asks and Claude's questions.

Why: in auto mode, and for anything the person's settings allow, Claude Code sends no permission prompt at all, so a gate built on prompts would silently not apply. The hook fires for every call, and "ask first" still reaches the person in every permission mode. The price is a dependence on a hook mechanism in Claude Code's internal protocol.
