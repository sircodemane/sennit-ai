# Stream-json spike: findings (2026-12-06, Claude Code 2.1.337, Windows)

Throwaway. `probe.mjs` drives one headless session per run; raw frames are in `logs/*.jsonl`.
The Agent SDK package is installed only to read its type definitions (`sdk.d.ts`, `sdk-tools.d.ts`), the reference for the wire format. Nothing imports it.

Launch: `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode <mode>`.
First frame: `control_request` `initialize` with `hooks: { PreToolUse: [{hookCallbackIds:[...]}], ... }`. Then the user message.
Every reply: `{type:"control_response", response:{subtype:"success", request_id, response:{...}}}`.

| # | Check | Result |
|---|---|---|
| 1 | Multiple-choice question | `AskUserQuestion` arrives as `can_use_tool` with the questions and options. Answer: `{behavior:"allow", updatedInput:{...input, answers:{"<question>":"<label>"}}}`. Claude read the answer. |
| 2 | Subagent status | `system/task_started` (task_id, tool_use_id of the `Agent` call), `task_progress`, `task_updated {status:"completed"}`, `task_notification`. The subagent's own tool calls carry `parent_tool_use_id` = the `Agent` call. Hook callbacks from inside it carry `agent_id`. `SubagentStop` fires. |
| 3 | Permission prompt | Unallowed call arrives as `can_use_tool` (with `decision_reason_type`). Deny: `{behavior:"deny", message}`; Claude saw the message and did not retry. |
| 4 | Gate on an already-allowed call | `PreToolUse` callback fires for every call, including ones settings allow (no `can_use_tool`) and calls inside subagents. `permissionDecision:"deny"` stopped `git --version`. `permissionDecision:"ask"` turned an allowed `echo` into a `can_use_tool` with `decision_reason_type:"hook"`. |
| 5 | Auto mode | `--permission-mode auto` works headless. The classifier approved a file write with no `can_use_tool` at all. The `PreToolUse` gate still blocked git. |

Consequences for the design:
- Gates must live in `PreToolUse`: in auto mode, and for anything a user's settings allow, `can_use_tool` never fires.
- `PreToolUse` "ask" is the "ask first" gate: it routes through the same permission card as a normal prompt.
- One permission card UI covers tool approvals, gate asks and `AskUserQuestion`.
- Startup is about 4 s (SessionStart hooks of the user's own plugins run first).
- The user's own plugins, hooks and output style load in headless sessions (124 commands at initialize; the explanatory output style's Insight blocks showed up in replies).

## Round 2 (2026-12-06): `probe2.mjs`, logs in `logs/p2-*.jsonl`

Spawned `claude.exe` directly (resolved with `where.exe` / `which`), no shell. Works.

| # | Check | Result |
|---|---|---|
| 6 | Interrupt | `control_request {subtype:"interrupt"}` replies `{still_queued:[]}`. The running tool gets a rejected `tool_result`, the turn ends with `result/error_during_execution`, and the same process takes the next message normally. (The spike's sleep was blocked, then backgrounded, so it never interrupted a running foreground command. Round 3 and the 2026-12-07 manual run did: the command dies within ~20 ms.) |
| 7 | Background work outlives an interrupt | A `run_in_background` Bash call kept running after the interrupt. When it finished, the session **started a turn on its own** (no user message). A session can become busy without Sennit sending anything. |
| 8 | Mid-turn message, `priority:"next"` | Folded into the running turn at the next tool boundary (Claude added the extra command and finished in one result). This is the CLI's "type while it works" behaviour. |
| 9 | Mid-turn message, `priority:"now"` | **Corrected 2026-12-07.** Cancels a *pending* hook or permission prompt (a `control_cancel_request`; the tool is rejected before it runs), but does not kill a tool that is already running: the turn ends only after it finishes. The spike only tested a pending prompt. To interrupt and say this, send `interrupt`, then the `now` message, back to back: the running tool is rejected within ~20 ms, and the message runs as the next turn with no `idle` in between (round 3, `probe3.mjs`). |
| 10 | Mid-turn message, `priority:"later"` | Queued; runs as its own turn after the current one. |
| 11 | Message lifecycle | Messages sent with a `uuid` get `command_lifecycle` frames: `queued`, `started`, `completed`. Enough to show "queued" chips in the UI. |
| 12 | Resume | `--resume <session_id>` in a new process: same session id, Claude remembers. **No history is replayed on stdout**, so Sennit must keep its own event log to redraw a conversation after a restart. Resume start-up is ~10 s here (SessionStart hooks run again with `SessionStart:resume`). |
| 13 | Model | `list_models` returns every model with display name and supported effort levels. `set_model` works mid-session (`{model:"claude-sonnet-5-5"}`; next `system/init` shows it). |
| 14 | Session state | With `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`, `system/session_state_changed` reports `running`, `requires_action` (a prompt is waiting) and `idle` (authoritative turn over). This is the status dot. Without the variable, none are sent. |
| 15 | Notices | `system/notification` (key, text, priority) and `system/informational` (content, level) exist in the types, but none fired in an idle 20 s session, and the "Auto-update failed" notice seen in the terminal CLI did not appear headless. The channel exists; the triggers could not be reproduced on demand. |
| 16 | `initialize` response | Carries `claude_code_version`, `account` (email, organization, subscription), `models`, `current_permission_mode`, `sandbox_enabled`, `session_state`, `capabilities`. Version gate and account display come for free. |

Also seen: the user's own hooks shape behaviour (a PreToolUse hook blocked a foreground `sleep 30`, and Claude backgrounded it instead).
| 17 | Gate "ask" in auto mode | `PreToolUse` `permissionDecision:"ask"` in `--permission-mode auto` still arrives as `can_use_tool`. The classifier does not take it. "Ask first" gates work in every mode. |
| 18 | Holding a gate open | Sennit can delay its reply to the `PreToolUse` callback. Held 70 s with default matcher settings: Claude sent `tool_progress` heartbeats every 30 s, then ran the tool when allowed. The default timeout is longer than 70 s (not measured). |
| 19 | Gate failure must block | Hook matchers default to `onFailure:"continue"`: a failed or timed-out callback **lets the tool run**. With `{timeout:10, onFailure:"block"}`, a timeout stopped the call ("PreToolUse hook did not respond before its timeout... The tool call was not executed"). Claude retried once and was blocked again. The `initialize` reply's `hook_on_failure_supported:true` confirms the CLI honours it. A host that sets "block" must refuse the session when that flag is missing. |
| 20 | Unanswered permission prompt | An ask-gate prompt (`can_use_tool`) left unanswered for 10 minutes in auto mode: no timeout, no heartbeat needed, no retry. Answered after 600 s, the tool ran and the turn finished normally. Permission prompts wait for the user. |
| 21 | Loading a skill | Round 4 (`probe4.mjs`, 2026-12-07, 2.1.337). When Claude calls its Skill tool, the result is "Launching skill: <name>" with `tool_use_result.commandName`. Then comes a separate `user` frame flagged `isSynthetic`, with `parent_tool_use_id: null`, holding the skill's whole text. That text starts "Base directory for this skill:" and the frame doesn't say which call it belongs to. A skill the user starts by typing `/name` sends no extra frame: its text never reaches the host. A built-in command such as `/cost` replies as ordinary assistant text, not as a synthetic frame. |
| 22 | Thinking text | Round 5 (`probe5.mjs`, 2026-12-07, 2.1.339, sonnet, effort medium). With Sennit's flags today, `thinking` blocks arrive with a `signature` and **empty** `thinking` text. Adding `--settings '{"showThinkingSummaries":true}'` makes them carry a short summary ("I'm treating the ball's value as 0.05."), and `system/thinking_tokens` then arrives as many small deltas instead of one. The setting is per process; the user's own settings are untouched. Logs: `logs/p5-plain.jsonl`, `logs/p5-summaries.jsonl`. |
| 23 | Prompt suggestions | Round 5. With `--prompt-suggestions`, Claude sends `{"type":"prompt_suggestion","suggestion":"open the probe-skill SKILL.md","uuid":…,"session_id":…}` about 0.6 s after `result` and the `command_lifecycle` `completed`. Not after every turn: in both runs the first turn got none and the second did (the CLI has back-off and "early conversation" rules). A `set_prompt_suggestions_paused` control request exists to pause them without a restart (not tested). |
| 24 | Live model, effort and permission mode | Round 6 (`probe6.mjs`, 2026-12-14, 2.1.339, haiku/sonnet; issue #7). All three change on a live process, idle or mid-turn, with no restart. `set_model {model:"sonnet"}` answers `{model:"claude-sonnet-5-5"}` (the resolved id). `set_permission_mode {mode}` answers `{mode}` (the mode now in force) and Claude also sends `system/status` with `permissionMode`; `bypassPermissions` is refused: `{subtype:"error", error_code:"bypass_not_launched"}`. `apply_flag_settings {settings:{effortLevel:"medium"}}` answers success with no body. Sent while a Bash call was running, all three took effect from the turn's next model call: the next `assistant` message had the new `message.model` and Bash saw the new `$CLAUDE_EFFORT`. The next turn's `system/init` shows the new model and mode. **Effort is never reported back**: `system/init` has no effort field (only `per_turn_effort_active`), so Sennit can only know the effort it set. Log: `logs/p6.jsonl`. |
