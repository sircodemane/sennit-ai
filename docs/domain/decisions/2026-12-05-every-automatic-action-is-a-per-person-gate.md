---
status: active
decided-by: user
summary: Every automatic action is a gate each person sets to auto, ask or off, and Sennit's code enforces it, not agent prompts.
terms: Gate, Tool gate
---

# Every automatic action is a per-person gate

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Where it comes from and § Gates) describes the earlier director tool, which did everything automatically, and the plan to share Sennit with colleagues. Some colleagues run agents in strict sandboxes or do not want agents merging branches or skipping human code review. The user, stated on 2026-12-05, set the rule that every automatic action is a gate each person configures with the options auto, ask or off.

Decision: no action happens automatically unless it is a gate that a person has set to auto. Each person configures their own gates, and Sennit's code enforces them. A gate that lives only in an agent's prompt does not count.

Why: a gate a colleague turns off must really be off and one they turn on must really hold, which a prompt cannot promise. Making automation a per-person setting is hard to retrofit once behaviour is built around always-on steps, and it trades the director tool's convenience for safety in shared use.
