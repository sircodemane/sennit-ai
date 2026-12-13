---
status: active
decided-by: user
summary: An open decision may wait for the person's answer indefinitely, and it never times out or interrupts anything.
terms: Decision, Normalized event
---

# An open decision waits for the person indefinitely

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Decisions by the user (this round)), backed by the spike findings (`spikes/stream-json/FINDINGS.md`, checks 18 and 20: a gate held 70 seconds and a permission prompt left 10 minutes both ran normally once answered).

Decision: a decision waiting for a person stays open until it is answered or Claude withdraws it. It never times out, is never answered on the person's behalf, and does not interrupt the session or any other work.

Why: the part 1 spec lists the rule without a reason. Derived, not stated: a decision that expired would either deny a call the person meant to allow or approve one they never saw. The spike findings show only that waiting is feasible, since Claude Code holds the call open. The cost is a session that sits blocked until someone returns.
