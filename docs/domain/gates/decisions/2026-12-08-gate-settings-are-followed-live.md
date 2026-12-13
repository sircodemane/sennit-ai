---
status: active
decided-by: user
summary: A change to a gate setting applies at once to running sessions and features; nothing snapshots the settings at the start.
terms: Tool gate, Workflow gate, Gate
---

# Gate settings are followed live

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Rules") for tool gates, and the part 2 spec (`2026-12-08-sennit-part2-workflow-slice-design.md`, § Gates) for workflow gates.

Decision: Sennit evaluates a tool gate from the current settings on every call, so a changed rule applies to sessions already running. A workflow gate applies from the next gate point of a feature already running, and a feature does not keep a copy of the settings it started under. There is no per-feature override of workflow gates.

Why: a person who tightens a gate in the middle of a run expects it to hold now, and a copy taken at the start would quietly keep the old setting. The cost is that a running feature can change course because a setting changed, and that two features of one project always share its settings.
