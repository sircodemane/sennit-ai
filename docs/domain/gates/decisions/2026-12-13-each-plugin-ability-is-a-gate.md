---
status: active
decided-by: user
summary: Each ability a live plugin uses is a per-plugin gate set to allow, ask or block, and an ask shows as a decision card.
terms: Live plugin, Gate, Gate action
---

# Each plugin ability is a gate

Context: live plugins do their own work through abilities Sennit gives them (`docs/domain/interface/decisions/2026-12-13-live-plugins-act-themselves.md`), such as reading or writing project files, talking to a session or running a command the plugin ships. Two ways to approve that were weighed on 2026-12-13: approve a plugin's abilities once, when it is built or changed, and let it run freely after; or make each ability a gate like tool gates.

Decision: each ability a live plugin uses is a gate for that plugin, with the tool gates' options allow, ask or block. Sennit's server enforces it and refuses any ability the plugin has not declared. An ask is held as a decision card like any other.

Why: the user chose it on 2026-12-13. It keeps live plugins under the rule that every automatic action is a per-person gate enforced by Sennit's code (`docs/domain/decisions/2026-12-05-every-automatic-action-is-a-per-person-gate.md`), at the cost of more prompts than a one-time approval for tools the person built themselves.
