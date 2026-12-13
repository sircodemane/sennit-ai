---
status: active
decided-by: user
summary: Notices from Claude Code are shown in the session that received them, and Sennit's own problems go in a separate health strip.
terms: Notice, Health strip, Session
---

# Claude's notices reach the session

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, "Decisions by the user (this round)" and § Notices and health). The code turns them into `notice` events in `server/claude/`.

Decision: what Claude Code says about itself (updates, plugin failures, compacting) is carried as a notice and shown in the session where it arrived. Acting on a notice (a reload button, a model switch) is not part of this. Problems that are Sennit's own are not notices: they go in the health strip.

Why: the part 1 spec states the rule without a reason. Derived, not stated: a headless Claude has no terminal to print a notice in, so without this the person would never see one. A consequence: two places keep a session's banners from mixing with Sennit-wide problems, at the cost of the person looking in both.
