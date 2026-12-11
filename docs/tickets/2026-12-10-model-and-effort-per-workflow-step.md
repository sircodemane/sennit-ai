---
title: Choose the model and effort for each step of the workflow
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/10
found: 2026-12-10, the user asked for it
---

## Now

Every session a feature starts uses the same model and effort: the project's new-session defaults. `sessionDefaults()` (`server/workflow/runner.ts:715-718`) reads `settings.defaults[projectId]` (`shared/types.ts:99`, `NewSessionDefaults`) and falls back to `model: 'default'` with no effort. Both places that start workflow sessions use it: the requirements chat (`runner.ts:186`) and every planning, implementer, fixer and reviewer session (`runner.ts:472`).

So the planner, the implementer and the reviewer all run on whatever you last picked for a plain session in that project, and you can't, for example, give planning and review a stronger model or more effort than the implementer.

Workflow settings (`WorkflowSettings`, `shared/workflow.ts:13-14`; `web/src/components/WorkflowSettings.tsx`) hold only the gates and a setup command, with a per-project override for each.

## Want

- In Workflow settings, a model and an effort for each step, one per `SessionKind` (`shared/workflow.ts:2`): Requirements, Planning, Implementer, Fixer, Reviewer.
- Each defaults to "Project default", which keeps today's behaviour (the project's new-session defaults).
- A project can override the global choice for any step, the same way it overrides gates (`workflowGatesFor`, `shared/workflow.ts:16-23`).
- The model list and the effort levels offered for each model come from Claude's own list (`ModelInfo.supportedEffortLevels`, `shared/types.ts:11`, from the settings cache). A model that no longer exists, or an effort level the chosen model doesn't support, is shown as such and falls back to the project default, rather than failing to start the session.
- A change applies to sessions started after it, including Retry and the next fixer or reviewer round of a running feature. Sessions already running keep their model and effort. The session header already shows each session's model and effort (`2026-12-07-show-effort-level.md`), so you can see which one a step used.

## Test first

- `server/workflow/runner.test.ts`: with the global Reviewer step set to a model and effort, a reviewer session starts with that model and effort, and an implementer session in the same feature still gets the project defaults.
- `shared/workflow.test.ts`: a project override for one step wins over the global setting; a step with no override, global or project, comes back as the project default.

## Notes

- Things to decide:
  - Whether a feature can override these too, when it's created (for example "this one is big: use a stronger model for planning").
  - Whether the permission mode belongs per step as well. `sessionDefaults()` returns it alongside the model and effort, and a reviewer that only reads may want a stricter mode than the implementer.
  - Whether to change a running session's model. `set_model` works mid-session (`spikes/stream-json/FINDINGS.md` #13), but changing a step that's halfway through is probably surprising. Proposed: not in this ticket.
- `sessionDefaults()` takes only the project id. It needs the session kind too, so the lookup is one function from (settings, project, kind) to (model, effort, permission mode), shared with the page so Settings can show what each step will use.
