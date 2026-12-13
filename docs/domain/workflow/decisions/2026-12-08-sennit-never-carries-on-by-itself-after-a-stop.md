---
status: active
decided-by: user
summary: After a restart, a failure or a turn that ends without the role's tool call, Sennit stops and shows the person instead of resuming, retrying or nudging on its own.
terms: Runner, Needs you (task), Workflow session, Feature
---

# Sennit never carries on by itself after a stop

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Features, "State", and § The task runner, bullets "A failed session", "A turn that ends without the role's tool call" and "Pause, resume and restart"). The spec marks the restart and the stopped-turn rules "my call": the spec author's choices, approved with the spec. The code is `server/workflow/machine.ts` and `server/workflow/runner.ts`.

Decision: when Sennit restarts, a feature that was running comes back paused with a Resume button, and agent work never resumes on its own. A failed session (crash, error, refused start) puts the feature in needs you with the reason and a Retry; nothing retries by itself. A turn that ends without the role's tool call is not guessed at (the agent may be asking a question): the task goes to needs you as "stopped without finishing" and the person replies in the chat or presses a Nudge button; there is no automatic nudging.

Why, as the spec gives it: a restart is often the person stopping things on purpose. For the stopped turn the spec says Sennit "doesn't guess which" case it is. A consequence, not a stated reason: an unattended run can sit waiting for a person where an automatic retry might have carried on.
