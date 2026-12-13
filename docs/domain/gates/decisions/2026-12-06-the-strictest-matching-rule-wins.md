---
status: active
decided-by: user
summary: When several tool gate rules match one call, the strictest action wins: block over ask over allow.
terms: Tool gate, Gate rule, Gate action, Strictest wins
---

# The strictest matching rule wins

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Rules"), restated for groups in the part 2 spec (`2026-12-08-sennit-part2-workflow-slice-design.md`, § Gates, "Tool group gates"). The code is `ACTION_RANK` in `server/gates/engine.ts`, and `docs/manual-checks.md` describes the same order.

Decision: when more than one rule matches a call (a rule for `git push` and another for `git push --force`, or a group rule and a single-tool rule), the strictest action applies: block, then ask, then allow. Order in the list, specificity and who wrote the rule do not matter. The one exception is a project override with the same tool and pattern as a personal rule, which replaces it before rules are compared.

Why: the alternatives were first match wins, or the most specific rule wins. Either lets a broad allow rule written for convenience silently open a narrower rule that someone wrote on purpose. Strictest wins means adding a rule can only tighten what the others say, at the cost that the only way to loosen a gate is to replace the rule itself.
