---
status: active
decided-by: user
summary: If the gate hook fails or times out the tool call is blocked, and Sennit refuses to run a Claude Code that cannot guarantee this.
terms: Gate hook, Startup refusal, Minimum supported version
---

# A failing gate hook blocks the call, and Sennit refuses a CLI that cannot guarantee it

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Architecture, "The Claude adapter", Initialize) and the spike findings (`spikes/stream-json/FINDINGS.md`, check 19). The code is in `server/claude/connection.ts` (`GATE_HOOK`, `onInitReply`).

Decision: the gate hook is registered so that a failed or timed-out hook blocks the tool call. At start-up Sennit checks Claude Code's reply and refuses the session, with a clear error, if the reply does not confirm both that the hook is applied and that Claude Code honours "block on failure".

Why: Claude Code's default is to let the tool run when a hook fails, which would turn any gate fault into an open door. Failing closed costs a refused session on a Claude Code that cannot promise it, and a blocked call on a gate fault, and was preferred because a gate that can silently open is not a gate.
