---
status: active
decided-by: user
summary: A shell command Sennit cannot read with confidence is treated as ask for every ask or block rule whose program it might involve, never as allow.
terms: Unclear command, Gate rule, Gate action, Tool gate
---

# An unreadable command asks and never passes

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Matching shell commands"). The code is `evaluateGate` and `shellCandidate` in `server/gates/engine.ts`, whose header says that when in doubt it asks.

Decision: Sennit splits each shell command into its simple commands before matching a rule. When it cannot read a command with confidence (`eval`, a shell started with text built at run time, an encoded PowerShell command, unusual quoting), any ask or block rule whose program could be involved applies as ask. A failure to read the command never means allow.

Why: the spec says parsing failure never means allow, and the gate fails open nowhere else in the design (a gate that fails open is a part 1 anti-goal). The spec gives no further reason for choosing ask over block. A consequence, not the user's stated reason: allowing what cannot be parsed would let a command written in a way the parser misses step around a gate, and asking costs the person some extra questions. A script file that Claude writes and then runs is the one case Sennit cannot see into, and the settings page says so.
