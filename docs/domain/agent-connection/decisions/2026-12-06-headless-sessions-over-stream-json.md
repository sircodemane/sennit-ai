---
status: active
decided-by: user
summary: Each agent is a headless Claude Code process that Sennit drives over stream-json, speaking the control protocol itself, on the person's own login, with its own chat interface.
terms: Headless session, Stream-json, Control protocol, Agent SDK type definitions
---

# Headless sessions over stream-json

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § How Sennit talks to agents: headless sessions over stream-json) settled how Sennit hosts Claude Code, after spiking the alternatives (`spikes/stream-json/FINDINGS.md`). The launch is in `server/claude/connection.ts` (`claudeArgs`).

Decision: every agent is a headless Claude Code process (`claude -p` with stream-json in and out) driven over its input and output. Sennit speaks the control protocol directly and draws its own chat interface from the events. It uses the Agent SDK's type definitions only as a reference and does not depend on the SDK library. Sessions run on each person's own Claude login, so no API key is needed.

Why: the alternatives were rejected.

- A browser terminal (a pseudo-terminal in the page) worked but the experience was very poor: copy and paste, stray characters, missing keys.
- Real terminal windows with a dashboard beside them mean jumping between windows, which is what Sennit exists to avoid.
- Claude Code's own background-agent view is a terminal, gates are weaker there, and the work would always span two windows.
- The Agent SDK library officially needs an API key for third-party apps, while the raw protocol gives the same control on the person's own login.

The cost is that the protocol is Claude Code's internal wire format and not a documented public interface; the decisions on keeping it in one layer and on CLI version tolerance answer that.
