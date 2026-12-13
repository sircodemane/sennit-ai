---
status: active
decided-by: user
summary: Agents hand their work back through tools Sennit hosts over the existing control channel, each role gets only its own tools, and no tool sets a task's status.
terms: Sennit tool, Role, Task status, Workflow session
---

# Agents hand work back through Sennit tools

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Approaches considered, § Spikes before building item 1, § Sennit's tools for agents). The user chose approach A, with a spike first; the spike ran on 2026-12-08 and A worked. The code is `server/workflow/tools.ts`.

Decision: the spec, the task list, a finished task and a review result come back to Sennit as calls to tools Sennit hosts for the session, validated the moment they arrive; a bad call returns an error the agent fixes in the same turn. Each role is offered only its own tools. No tool sets a task's status or finishes work for the agent: Sennit moves status itself, from what it observes. Later tools (announcing, requesting a task, reporting an assessment) follow the same rule.

Why, as the spec gives it: calls are checked on arrival and errors reach Claude at once; there is no extra process to clean up; nothing is written outside the clone, which matters for strict sandboxes; and agents only get the tools Sennit chooses. The cost the spec names is more reliance on the undocumented control protocol. Rejected: a separate server process passed to Claude (a second process per session to clean up on Windows and a local endpoint to secure), and agents writing files that Sennit reads at turn end (strict sandboxes may block the writes, bad output is found only after the turn, and agents could edit what they should not).
