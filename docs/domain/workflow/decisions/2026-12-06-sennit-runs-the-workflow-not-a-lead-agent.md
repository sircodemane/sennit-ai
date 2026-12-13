---
status: active
decided-by: user
summary: Sennit's own code runs each feature through its tasks, starting a fresh session for each role and round; there is no long-running lead agent.
terms: Runner, Workflow session, Role, Feature, Task
---

# Sennit runs the workflow, not a lead agent

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Sennit runs the workflow, not a lead agent) decides it, and the part 2 spec (`2026-12-08-sennit-part2-workflow-slice-design.md`, § Intent) restates it ("There is no lead agent; Sennit's code runs the workflow"). The code is `server/workflow/runner.ts` and `server/workflow/machine.ts`.

Decision: a runner in Sennit's code moves each feature through its tasks. For every role and every round (an implementer, a review, a fix) it starts a fresh session, tagged with its feature, task and role. No agent stays alive to direct the others.

Why, as the overview gives it: superpowers is not guaranteed to be installed, the gates have to be real (enforced by code, not by an agent's instructions), and tasks are already structured data. Fresh sessions per role follow superpowers' subagent-driven development; the spec cites that as the model and gives no separate reason. Rejected alternative: a long-running lead agent that dispatches the others, which is easy to propose again because that is how superpowers works.
