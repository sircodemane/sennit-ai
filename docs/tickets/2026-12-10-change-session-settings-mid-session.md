---
title: Change a session's model, effort and permission mode from its header, mid-session
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/7
found: 2026-12-10, raised by the user
---

## Now

A session's model, effort and permission mode are chosen in the New session form and fixed for the life of the session.

- **Where they live:** they're stored on the session (`SessionSummary`, `shared/types.ts:84-85`; set at `server/sessions/manager.ts:179-194`) and passed to Claude only when it starts or resumes, as `--model`, `--effort` and `--permission-mode` (`server/claude/connection.ts:158-161`).
- **The header:** it shows the model and the effort as plain chips (`web/src/components/Conversation.tsx:231-232`). It doesn't show the permission mode at all. Clicking the chips does nothing.
- **The stored values can go stale.** Claude reports the live model and permission mode in every `system/init`, which Sennit turns into a `session.info` event (`server/claude/translate.ts:111-112`), but the manager only keeps the Claude session id from it (`manager.ts:604-606`). Claude can change the mode itself (leaving plan mode when it finishes planning), so the stored mode can be wrong.

## Want

- **Three chips:** the header shows the model, the effort and the permission mode, and each opens a small menu to change it for this session.
  - Models and their effort levels come from Claude's list (the settings cache, `ModelInfo.supportedEffortLevels`). Changing the model drops an effort level the new model doesn't support, and says so.
  - Permission modes are the ones the New session form offers (`PERMISSION_MODES`, without `bypassPermissions`).
- **The change lasts:** it applies to this session from then on, survives the session sleeping and waking, and survives a Sennit restart. It's saved on the session and used by every resume. It doesn't change the project's defaults for new sessions.
- **Timing:**
  - With the session idle or asleep, the change applies at once.
  - While a turn is running, a change Claude can take live applies at once. Anything that needs a restart is shown as waiting ("applies after this turn") and applies when the turn ends, never by stopping the turn.
- **Visible in the conversation:** each change adds a line to the conversation ("Model changed to Sonnet 5.5"), so later replies can be read against the settings they ran with.
- **The header shows the live values:** it follows Claude's own report (`session.info`), not only what was chosen, and the stored session is updated to match. A mode that Claude changes itself shows correctly.
- **Gates still hold in every mode.** The permission-mode menu says so, for example "Sennit's gates still ask in every mode". Gates run in `PreToolUse`, which fires in auto mode and for calls your settings already allow (overview spec, Decisions).
- **Workflow sessions** can be changed the same way. This changes that one session, not the workflow's per-step settings (`2026-12-10-model-and-effort-per-workflow-step.md`); a fixer or reviewer started later still uses the step's setting.

## Test first

- `server/sessions/manager.test.ts` (fake Claude): changing an idle session's model sends `set_model` and saves the new model on the session. After the session sleeps and wakes, the resume starts Claude with `--model <new>`.
- `server/sessions/manager.test.ts`: a `session.info` with a different `permissionMode` updates the stored session and broadcasts it.
- `web/src/components/Conversation.test.tsx`: the permission mode chip shows the session's mode. Choosing another model from the model chip posts the change.

## Notes

- **What Claude can change live:**
  - Model: `set_model` works mid-session (`spikes/stream-json/FINDINGS.md` #13).
  - Permission mode: the Agent SDK has a mode-change control request, but the spike didn't test it. Check its name and behaviour against the CLI (the SDK's `sdk.d.ts`, as the spike did).
  - Effort: no control request is known. Find out whether one exists.
  - Anything that can't change live falls back to a restart: end the process when the turn is over and resume it (`--resume`) with the new flags, as waking a sleeping session already does (`manager.ts:507-513`).
- **Proposed by Claude:** one route, `POST /api/sessions/:id/settings` with any of `{ model, effort, permissionMode }`, validated like the New session form (`manager.ts:179-181`). It returns what applied now and what waits for the turn to end.
- **Mid-turn changes:** a mode change mid-turn takes effect from the next tool call. That's the main reason to allow it at all: switching to `acceptEdits` during a long turn stops the remaining edit prompts.
- **Related:** `2026-12-07-show-effort-level.md` (closed; its Notes already said the header must follow the live value once settings can change), `2026-12-10-fetch-claude-info-at-startup.md` (the model list the menus need).
