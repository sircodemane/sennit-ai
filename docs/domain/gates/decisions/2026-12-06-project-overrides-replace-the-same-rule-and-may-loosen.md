---
status: active
decided-by: user
summary: A project override with the same tool and pattern replaces the personal rule in that project, and may loosen it as well as tighten it.
terms: Personal gate, Project override, Gate rule, Pattern
---

# A project override replaces the same personal rule and may loosen it

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Rules"). The code is `effectiveRules` in `server/gates/engine.ts`, and `docs/manual-checks.md` ("Where things are set") describes the same behaviour.

Decision: a person keeps one personal list of rules and, optionally, a list per project. A project rule with the same tool and the same pattern as a personal rule takes its place in that project, whether it is stricter or looser (a sandbox repo can say "git push: allow"). A project rule with a different pattern replaces nothing; both apply and the strictest wins.

Why: the spec says all these rules are the person's own, so a project may loosen as well as tighten (marked "my call" by the spec author, approved with the spec), and gives "in this sandbox repo, `git push` is fine" as the example. A consequence, not a stated reason: a project cannot hold a personal gate in place, and an override must repeat the exact pattern to replace a rule, since a narrower allow loses to the stricter rule.
