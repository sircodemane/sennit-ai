---
status: active
decided-by: user
summary: Gates are personal settings only; a project cannot set a minimum that a person cannot loosen.
terms: Gate, Personal gate, Project override
---

# Gates are personal, with no project minimums

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Decisions by the user, "Tool gates are personal only", and § Non-goals, "Project-level gate minimums"). The part 2 spec (`2026-12-08-sennit-part2-workflow-slice-design.md`, § Gates) keeps workflow gates personal with per-project overrides, as for tool gates.

Decision: every gate is a setting each person makes for themselves. Sennit has no checked-in project file that sets a gate colleagues cannot loosen. A project can only hold its own override of one person's gates.

Why: the alternative was a minimum a team could check in and no colleague could loosen, which would let a team set a floor on what agents may do. The user chose personal settings and left minimums out ("for now", user's decision); the spec gives no further reason. The cost is that nothing in Sennit stops a person loosening a gate their team would want held. Such a floor has to come from Claude Code's own sandbox and deny rules, which Sennit never loosens.
