---
status: active
decided-by: user
summary: Sessions load the person's own Claude Code setup, and Sennit's gates can only add restrictions on top of it, never loosen it.
terms: Headless session, Gate hook
---

# The person's own Claude Code setup always loads

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § How Sennit talks to agents, "Consequences") and the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Constraints). The spike showed a user's own hook changing Claude's behaviour (`spikes/stream-json/FINDINGS.md`).

Decision: a Sennit session loads whatever the person has set up for Claude Code: settings, permission rules, deny rules, plugins, hooks and output style. Sennit works with whatever is there, including strict sandboxes and other people's hooks. Its gates add restrictions on top and never loosen what the person's own settings say.

Why: the part 1 spec lists "Sennit loosening anything in a person's own Claude Code setup" as an anti-goal, and isolating sessions would drop safeguards colleagues rely on. Derived, not stated: isolation would also make Sennit's agents behave differently from the person's terminal. The cost is that start-up is slow (the person's start-up hooks run each time) and that a person's plugins can clash with Sennit's own prompts.
