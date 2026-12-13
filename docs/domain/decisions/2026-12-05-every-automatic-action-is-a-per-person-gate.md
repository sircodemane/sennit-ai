---
status: active
decided-by: user
summary: Every automatic action is a gate each person sets, with options that fit the gate, and Sennit's code enforces it, not agent prompts.
terms: Gate, Tool gate
---

# Every automatic action is a per-person gate

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Where it comes from, § Goals, non-goals, anti-goals and § Gates) describes the earlier director tool, which did everything automatically, and the plan to share Sennit with colleagues. Some colleagues run agents in strict sandboxes or do not want agents merging branches or skipping human code review. The user, stated on 2026-12-05, set the rule that every automatic action is a gate each person configures with the options auto, ask or off. The user, stated on 2026-12-12, kept the tool gates' allow, ask or block, so the options are set per gate rather than one shape for all.

Decision: no action happens automatically unless a gate that person set lets it. Each gate has the options that fit what it controls: tool gates are allow, ask or block, and workflow actions are auto or ask, some with off. Each person configures their own gates, and Sennit's code enforces them. A gate that lives only in an agent's prompt does not count.

Why: a gate a colleague turns off must really be off and one they turn on must really hold, which a prompt cannot promise. A consequence, not a stated reason: it trades the director tool's convenience for safety in shared use.
