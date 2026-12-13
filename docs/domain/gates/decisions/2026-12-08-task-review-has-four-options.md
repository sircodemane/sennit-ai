---
status: active
decided-by: user
summary: Gate options differ by gate, and task review has four options (off, agent, human, agent then human) so that a fully unattended run is possible.
terms: Gate, Workflow gate, Task review, Plan review
---

# Task review has four options, and options differ by gate

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Gates) lists per-person gates with different option sets, and the part 2 spec (`2026-12-08-sennit-part2-workflow-slice-design.md`, § Gates) revises one of them. The code is `shared/workflow.ts` (`TaskReviewGate` and the other gate types). The product-wide decision `docs/domain/decisions/2026-12-05-every-automatic-action-is-a-per-person-gate.md` states that every automatic action is a per-person gate.

Decision: a gate offers the options that fit what it controls. A workflow action is auto or ask, some with off; a review checkpoint names who reviews. The overview's per-commit review (human, agent, off, where agent meant agent then human) became task review with four options: off, agent, human, and agent then human. Agent review stays optional, and any combination is allowed, including none.

Why: with only three values an agent review could not run without a human also reviewing, so an unattended run was impossible. The user liked the director doing everything automatically and colleagues may not, so the options had to span both. The price is that gates do not share one set of values, so each gate's options have to be learned and its settings validated on their own.
