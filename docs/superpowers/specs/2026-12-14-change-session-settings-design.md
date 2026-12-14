# Change a session's model, effort and permission mode mid-session

Issue: #7. Approved in conversation on 2026-12-14.

## Intent

A session's model, effort and permission mode are fixed when it starts. People change course mid-session: they drop to a cheaper model, raise effort for a hard step, or switch to "Accept edits" partway through a long turn to stop the edit prompts. Today that means starting a new session and losing the conversation. The header should show all three settings, let each be changed in place, and keep showing what is really in force.

## Goals

-   The session header shows three chips: model, effort and permission mode. The mode shows in plain words ("Accept edits"), using `PERMISSION_MODE_INFO` from #42.
-   Each chip opens a small menu to change that setting for this session:
    -   Model: the models in Claude's list (the settings cache, `cache.models`), with the fallback aliases when the cache is empty, as the New session form does.
    -   Effort: "Model default" plus the levels the session's model supports (`ModelInfo.supportedEffortLevels`). Hidden when the model has none, as in the New session form.
    -   Permission mode: `PERMISSION_MODES` (never `bypassPermissions`), each with its one-line description, and the line "Sennit's gates still ask in every mode."
-   A change applies at once, whether the session is idle or mid-turn. Claude takes it from its next model call (FINDINGS #24). It is never held until the turn ends, and never applied by stopping the turn.
-   A change on a sleeping session (no Claude process) is saved and used when the session wakes, through the launch flags.
-   A change lasts: it is saved on the session (`SessionMeta`), used by every resume, and survives sleeping and a Sennit restart. It never changes the project's defaults for new sessions.
-   Each change adds a line to the conversation, such as "Model changed to Sonnet 5.5", so later replies can be read against the settings they ran with.
-   Switching to a model that doesn't support the session's effort level resets effort to the model's default, and the line says so: "Model changed to Haiku 5.5; effort reset to the model's default".
-   The header follows Claude's own report of the permission mode. When Claude changes the mode itself (leaving plan mode after a plan is approved), the stored session and the chip follow, and a line says so: "Claude switched to Accept edits".
-   If Claude refuses a change, nothing is saved, the chip stays as it was, and the error shows inline in the menu.
-   Workflow sessions can be changed the same way. This changes that one session only, not the workflow's per-step settings.

## Non-goals

-   Changing the project's defaults from the header.
-   Following a `/model` or `/effort` the person types as a message. These change Claude without Sennit knowing. That's the slash-commands work (#2), parked.
-   Per-step model and effort for workflows (#10).
-   `bypassPermissions`, in any form.

## Anti-goals

-   Stopping or restarting a running turn to apply a change.
-   A header that shows a setting that isn't in force: a change saved but refused by Claude, or a mode Claude has left.
-   Weakening gates: they are hooks, so they apply in every mode (`docs/domain/agent-connection/decisions/2026-12-06-gates-live-in-the-gate-hook.md`).

## Constraints and protocol facts (FINDINGS #24, CLI 2.1.339)

-   `set_model {model}` → `{model: "<resolved id>"}`. The id (`claude-sonnet-5-5`) is not the alias Sennit stores (`sonnet`, `default`).
-   `set_permission_mode {mode}` → `{mode}`, the mode now in force. Claude also sends `system/status` with `permissionMode`. `bypassPermissions` is refused with `error_code: "bypass_not_launched"`.
-   `apply_flag_settings {settings: {effortLevel}}` → success, no body. `effortLevel: null` goes back to the model's default effort.
-   All three take effect from the turn's next model call, mid-turn included.
-   Claude never reports effort back. Sennit can only know the effort it set.
-   `system/init`, at the start of each turn, carries `model` (resolved id) and `permissionMode`. Sennit turns it into `session.info` (`server/claude/translate.ts:111`), but the manager keeps only the Claude session id from it (`server/sessions/manager.ts:611`).
-   The Agent SDK types (v0.3.346) target CLI 2.1.346. The gap to 2.1.339 is a patch gap: no extra checking needed (`docs/domain/agent-connection/decisions/2026-12-09-cli-version-tolerance.md`).
-   This is a protocol change: its pull request lists the affected rows of `docs/manual-checks.md` and adds a row for this behaviour (verification rule 7).

## Approaches

1.  **Live control requests (picked).** Send `set_model`, `apply_flag_settings` and `set_permission_mode` to the running process; save on success. Instant, works mid-turn, keeps the conversation going.
2.  **Restart and resume.** End the process after the turn and resume it with new flags, as waking a sleeping session does. This was the issue's fallback for anything that couldn't change live. FINDINGS #24 shows everything can, so this would only add waiting and a cold start.
3.  **Send `/model` and `/effort` as messages.** These queue behind a running turn, show as user messages, and have no mode equivalent.

The person picked 1, with sleeping sessions saved and applied at wake (which already works through the launch flags).

## Decided in conversation

-   Three chips, each opening a small menu. The mode chip uses the plain labels and descriptions from #42.
-   Applies at once, even mid-turn. A line in the conversation for every change.
-   Unsupported effort after a model switch resets to the model's default, and says so.
-   Lasts for the session, never touches project defaults.
-   Follows Claude's own report for the mode. Refusals leave the chip unchanged and say why.

## Calls made by Claude (correct any)

-   **One route:** `POST /api/sessions/:id/settings` with any of `{ model, effort, permissionMode }`, validated like New session (`server/sessions/manager.ts:179-185`). `effort: null` means the model's default. It returns the updated `SessionSummary`, or an error with Claude's reason. Several fields in one request apply in order: model, then effort, then mode. Each is saved as soon as Claude accepts it, so a refusal partway leaves the earlier ones applied, and the error names the one that failed.
-   **The model chip shows what you chose, not Claude's resolved id.** Claude reports the model as a resolved id that doesn't match the aliases in Claude's list. Following it would show `claude-sonnet-5-5` instead of "Sonnet 5.5". Only the mode follows Claude's report.
-   **Claude's mode report comes from both `system/init` and `system/status`.** Either one updates the stored mode when it differs, records a "Claude switched to …" line, and broadcasts the session. A report that matches a change Sennit just made adds no second line.
-   **The conversation line is its own event** (`settings.changed`, with the fields that changed, who changed them (`you` or `claude`), and an effort reset flag), recorded in the session's log, not a `notice`. The timeline words it, so logs stay plain data.
-   **Menus:** a small popover under the chip, reusing the look of the project menu in the sidebar (`ProjectGroup.tsx`). Escape and a click outside close it. The current value is marked. Each choice applies on click, with no Save button. The browser check (verification rule 6) shows how it looks; the person can react to the screenshots in the pull request.
-   **While a change is in flight** the chip shows the new value dimmed until Claude answers, then the saved value. Another change to the same session waits for the first.
-   **A session that is starting** (process launching): the change is saved at once. The launch reads its flags before Claude is ready, so a change can land after the flags were built. Once Claude is ready, the manager compares the saved settings with the flags it launched with and sends a live request for each difference. Otherwise Claude's first `system/init` would report the old mode, and following that report would overwrite the person's choice with a false "Claude switched to …" line.
-   **Effort reset on a model switch is the server's call, and only on known facts.** It resets only when Claude's list gives the new model's levels and they don't include the session's effort. Then the route sends `apply_flag_settings {effortLevel: null}` after `set_model`, and the event carries the reset flag. When the levels are unknown (empty cache, or a model missing from the list), the effort is kept. A wrong "effort reset" line is worse than keeping a level Claude may quietly ignore.

## Left to the builder

-   Where the control requests live in `ClaudeConnection` (beside `interrupt` and `stop_task`) and how the manager serialises changes per session.
-   The exact wording of each line, within the examples above.
-   Test layout, following the issue's "Test first" list: manager tests with the fake Claude (live change sends the request and saves; sleeping change is used at wake; a mode report updates the stored session), route validation, and the header chips and menus in `Conversation.test.tsx`.
-   The fake Claude may need `controlReplies` entries for the new subtypes, including an error reply.
