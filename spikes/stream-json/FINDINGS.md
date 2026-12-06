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
