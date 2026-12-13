---
status: active
decided-by: agent
summary: A shell command that a skill runs is denied, not asked about, when an ask or block rule matches it, because such commands cannot be approved interactively.
terms: Gate hook, Gate action, Gate rule, Tool gate
---

# An ask rule denies a skill's shell command

Context: inferred from the code and the manual checks, not stated in a spec. The part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "How a call is gated") only asks the builder to check whether skill shell commands bypass the normal gate and to gate them the same way if so. The code (`server/claude/connection.ts`, the `skill` branch of the gate reply, added 2026-12-06) and `docs/manual-checks.md` ("Skill shell commands") show what was built.

Decision: Sennit applies its gate rules to the shell commands that a skill's text runs, as it does to any tool call. A skill command has no approval prompt, so a rule that says ask denies it exactly as a block rule does. The person gets a notice naming the skill, the command and the rule, with how to allow it: set that rule to allow, either personally or with a project override of the same tool and pattern.

Why: the alternatives were to let the command run, which would open every ask rule to anyone who puts the command inside a skill, or to hold it, which has nowhere to hold it. Denying with an explanation fails closed and tells the person how to allow it on purpose.
