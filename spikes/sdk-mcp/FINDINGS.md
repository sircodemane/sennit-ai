# SDK MCP spike: findings (2026-12-08, Claude Code 2.1.339, Windows)

Throwaway. `probe.mjs` drives one headless session per run and plays the MCP server itself; raw frames are in `logs/<scenario>.jsonl`.
Question: can Sennit register its own in-process MCP tools over the control channel, so Claude calls them and Sennit answers? Wire reference: Agent SDK 0.3.337 `sdk.d.ts` and `sdk.mjs` (read only, nothing imports it).

Launch: same flags as `stream-json/probe2.mjs` (`--permission-mode default --model haiku`, cwd `sandbox/`). No `--mcp-config`: the SDK itself never puts sdk servers on the command line, it only names them in `initialize`.

## How it works on the wire

1. Register: name the server in `initialize`.
   `{"type":"control_request","request_id":"A-req-1","request":{"subtype":"initialize","hooks":{"PreToolUse":[{"hookCallbackIds":["gate"]}]},"sdkMcpServers":["sennit"],"sdkMcpServerConfigs":{"sennit":{"tools":[{"name":"save_note","permission_policy":"always_ask"}]}}}}`
   (`sdkMcpServerConfigs` is optional: per-server `timeout` in ms and per-tool `permission_policy`.)
2. The CLI then runs the MCP handshake through `control_request` `mcp_message` frames, around the time it answers `initialize` and before `system/init`:
   `{"type":"control_request","request_id":"<uuid>","flush":true,"request":{"subtype":"mcp_message","server_name":"sennit","message":{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"claude-code","version":"2.1.339"}}}}}`
   then `notifications/initialized` (no id), then `tools/list` (id 1). Tool calls come later as `tools/call`:
   `{"subtype":"mcp_message","server_name":"sennit","message":{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"save_note","arguments":{"text":"buy milk"},"_meta":{"claudecode/toolUseId":"toolu_01HT…","progressToken":2}}}}`
3. Answer every one with a normal success, the JSON-RPC reply under `mcp_response`:
   `{"type":"control_response","response":{"subtype":"success","request_id":"<same>","response":{"mcp_response":{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"Saved note note-1 …"}]}}}}}`
   - `initialize` result: `{protocolVersion:<echo the client's>, capabilities:{tools:{}}, serverInfo:{name,version}}`.
   - `tools/list` result: `{tools:[{name, description, inputSchema}]}` (plain JSON Schema).
   - A notification (no `id`) gets the SDK's dummy ack: `{"mcp_response":{"jsonrpc":"2.0","result":{},"id":0}}`.
   - Tool error: `result: {isError:true, content:[{type:"text", text:"…"}]}`. It reaches Claude as `tool_result` with `is_error:true` and that text.
   - Unknown method: JSON-RPC `error: {code:-32601, message}`. Unknown server: the SDK throws, i.e. a control `error` response.
   - `_meta["claudecode/toolUseId"]` ties the call to the `tool_use` block (and to the hook and `can_use_tool` frames, which carry the same `tool_use_id`).

`system/init` lists the server as `{"name":"sennit","status":"connected","source":"sdk"}` and the tools as `mcp__sennit__save_note`, `mcp__sennit__save_tasks`.

## Checks

| # | Check | Result |
|---|---|---|
| 1 | Claude sees and calls the tool; reply reaches Claude (`basic`) | Works. Names are `mcp__<server>__<tool>`. The tools are **deferred**: Claude first calls `ToolSearch {"query":"select:mcp__sennit__save_note"}` (result is a `tool_reference`), then the tool. Claude quoted Sennit's confirmation code back. ~0.3 s per call round trip. |
| 2 | Tool error, retry in the same turn (`error`) | Works. `isError:true` arrived as `tool_result` `is_error:true` with Sennit's text verbatim; Claude retried with corrected input in the same turn and that succeeded. |
| 3 | Call from a subagent (`subagent`) | Works. The `tools/call` arrived on the same control channel; its `tool_use`/`tool_result` carry `parent_tool_use_id` = the Agent call, and the PreToolUse callback carries `agent_id`. The `mcp_message` itself does not say which agent made the call; correlate by `_meta["claudecode/toolUseId"]`. |
| 4 | PreToolUse gate (`deny`) | Works. The hook fires for the sdk tool like any other, with `tool_name:"mcp__sennit__save_note"` and `mcp_server:{"name":"sennit","source":"sdk"}`. `permissionDecision:"deny"` stopped it: no `can_use_tool`, no `tools/call`; Claude got "PreToolUse:mcp__sennit__save_note hook error: Sennit gate: …" and did not retry. |
| 5 | Resume (`resume`) | Works. New process with `--resume <id>` and `sdkMcpServers:["sennit"]` again: a fresh handshake, same session id, the tool was called straight away, and Claude remembered the first process's call. The host must re-register on every spawn; nothing is persisted. |
| 6a | Permission in `default` mode (`basic`) | By default each call asks: `can_use_tool` with `tool_name`, `display_name:"Save Note"`, `mcp_server:{name,source:"sdk"}`, `server_policy_ask_only:true`, `permission_suggestions`. Order: PreToolUse hook, then `can_use_tool`, then `tools/call`. |
| 6b | Pre-allow (`allowed`) | `--allowedTools mcp__sennit__save_note`: no `can_use_tool` for it (unlisted tools still ask). PreToolUse still fires. Per `sdk.d.ts`, `permission_policy:"always_allow"` is **ignored** for sdk servers. |
| 6c | Per-tool policy (`askpolicy`) | `always_ask` overrode `--allowedTools` (`can_use_tool` with `decision_reason_type:"rule"`, `decision_reason_rule_source:"mcpServerPolicy"`); `always_deny` **removed the tool from the tool list**. |

## Consequences for the design

- A works: Sennit can be an MCP server with no SDK, no extra process, no port: three JSON-RPC methods behind one new `control_request` subtype.
- Register on every spawn and every resume (`sdkMcpServers` in `initialize`); keep answering `mcp_message` for the life of the process.
- Spawn with `--allowedTools mcp__sennit__<tool>,…` so Sennit's own tools never raise a permission card; per-person gating stays in PreToolUse (it fires for sdk tools, including from subagents).
- Tools are deferred behind ToolSearch on first use, so good descriptions matter; naming the full `mcp__sennit__…` name in the brief helps.
- `tools/call` has a per-server timeout (`sdkMcpServerConfigs.<name>.timeout`, ms, else `MCP_TOOL_TIMEOUT`); not measured.
- Not tested: `sdkMcpServerManifests`, `mcp_set_servers` mid-session, server-to-client notifications.

Verdict: **A works.**
