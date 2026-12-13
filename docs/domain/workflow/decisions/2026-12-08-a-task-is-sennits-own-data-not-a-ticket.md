---
status: active
decided-by: user
summary: A task is data Sennit owns for its own workflow, not a ticket and not one-to-one with a tracker's tickets, and it starts simple and is changed after colleagues use it.
terms: Task, Task status, Feature
---

# A task is Sennit's own data, not a ticket

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Tasks, "the user's conclusion, 2026-12-08" and "the user's call"). The older overview speaks of tickets and streams; the code and the later specs say task and feature. The fields are in `shared/workflow.ts`.

Decision: a task is a record Sennit keeps for its own workflow and edits in its own interface. It is not a ticket in the human sense and is not one-to-one with a Jira ticket; a person can paste a ticket's text as a feature's starting point. Only Sennit writes its status. The task starts simple (what is true now, what should be true, how to tell it is done, the test to write first, the areas it touches, what it depends on) and is changed once colleagues have used it.

Why, as the spec gives it: it states the conclusion and the call to start simple without further reasons. The lessons it took from how Sennit's own work is tracked (keep "now" and "want" apart, ask for the test first, keep status as data) are the stated reasons for the shape of the fields, made generic.
