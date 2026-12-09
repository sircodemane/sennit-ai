# Sennit part 1: Foundation (design)

Status: design, 2026-12-06. Read `2026-12-06-sennit-overview.md` first: it holds the product picture, the decisions this part builds on, and the roadmap. Protocol facts below come from `spikes/stream-json/FINDINGS.md` (rounds 1 and 2), numbered there as #1 to #20.

## Intent

Part 1 makes Sennit useful on its own, before any workflow exists: a local web page where you start and talk to any number of Claude Code sessions across all your repos, see what each is doing, and answer everything that blocks them from one inbox. Tool gates you set yourself hold in every session.

It is for the user first, then colleagues at work on macOS, Linux and Windows. The reason it exists is to stop jumping between terminal windows. The conversation UI has to be at least as comfortable as the terminal for everyday typing (copy, paste, Shift+Enter, multi-line).

## Goals

- One Sennit for all your repos. Add projects; sessions are grouped by project.
- Start, talk to, stop and resume any number of headless Claude sessions.
- See each session's actions as rows that open for details, subagents nested under their `Agent` call, and background tasks.
- Type while Claude works: messages join the running turn. Stop a turn.
- One "Needs you" inbox across all sessions for permission prompts, gate asks, Claude's questions and plan approvals, each answerable in place.
- Personal tool gates (allow / ask / block per rule) that hold in every permission mode, including auto, and fail closed.
- Sessions survive a Sennit restart: full history visible, resumable.
- Claude's own notices shown in the session they belong to.

## Non-goals (part 1)

- The workflow (requirements, tickets, stream runner, reviews), the artifact store's workflow content, worktree creation, research sessions: parts 2 to 4.
- Controls for changing model, permission mode, effort or reloading plugins mid-session. The protocol supports them (#13); the user wants them later as UI controls.
- Slash commands typed in chat. The user is not concerned about them.
- Project-level gate minimums (a checked-in file colleagues can't loosen). Gates are personal only for now (user's decision).
- Image or file attachments in messages.
- Layouts B and C. Part 1 builds layout A, structured so the others can be added (see UI).
- Team or multi-machine use; other harnesses.

## Anti-goals

- A gate that fails open. If Sennit crashes, hangs or misses a callback, gated tools must be blocked, not run.
- Sennit loosening anything in a person's own Claude Code setup. Gates only add restrictions.
- A slower or clumsier typing experience than the terminal.
- Losing a conversation's history because Sennit restarted.

## Constraints

- **Cross-platform, equally.** Every path through `node:path`; compare paths case- and slash-insensitively on Windows. Resolve the `claude` binary per platform and spawn it without a shell (proven in round 2). Kill process trees per OS. No package that needs a compiler. CI runs on macOS, Linux and Windows.
- **The control protocol is undocumented.** It is the Agent SDK's internal wire format. Keep all of it in one module; check the CLI version at start-up (`claude_code_version` in the `initialize` reply, #16). Tested on Claude Code 2.1.337.
- **The user's own setup loads in every session**: settings, permission rules, plugins, hooks, output style (round 1). Sennit must work with whatever is there, including strict sandboxes and other people's hooks (#7 showed a user hook changing Claude's behaviour).
- **Each session runs on the person's own Claude login.** No API key.
- Start-up is about 4 s for a new session and about 10 s for a resume on the user's machine (SessionStart hooks run each time, #12).

## Approaches considered

How Sennit talks to Claude was settled in the overview: headless `claude -p` over stream-json with the SDK control protocol, no SDK library, no terminal. Part 1's open choice was the UI stack:

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | React + Vite, TypeScript throughout | Components and one shared store suit three panes now and other layouts later; mature libraries for markdown, code highlighting and long lists. Bigger dependency tree and a build. |
| B | Svelte + Vite | Less code, smaller output; thinner library ecosystem, fewer colleagues know it. |
| C | No framework (like the workstreams board) | Near-zero dependencies; but a streaming chat with nested rows, an inbox and switchable layouts means hand-writing a small framework. |

The user chose A because colleagues who join the project will know React and Vite. A build step was needed anyway: Node will not strip TypeScript types inside `node_modules`, so a published package must ship compiled JavaScript.

## Decisions by the user (this round)

- One Sennit for all repos (not one per repo).
- Notices from Claude ("Plugins updated, reload…", "Auto-update failed…") must reach the UI. Acting on them (reload buttons, model switch) comes later.
- Tool gates are personal only, with per-project overrides; no project minimums for now.
- React + Vite.
- An ask may wait in the inbox indefinitely; it must never time out or interrupt anything (verified, #20).
- "Always allow" on a permission card behaves as in the terminal: saved where Claude suggests, with the place shown on the button.

Everything else below is a proposal the user accepted in the conversation, or is marked as a builder's call.

## Architecture

```
 Browser tab(s)                        Sennit server (Node, one process)                         Claude processes
 ┌───────────────────┐  SSE: events    ┌──────────────────────────────────────────────┐  stdio   ┌───────────────┐
 │ React app         │◀────────────────│ HTTP API ── Session manager ── Gate engine   │◀────────▶│ claude -p …   │
 │ one store         │  POST: actions  │               │        │                     │  stream- │ (one per      │
 │ stream list │ chat│────────────────▶│          Inbox      Agent connection          │  json    │  live session)│
 │ │ inbox           │                 │               │     (Claude adapter)         │          └───────────────┘
 └───────────────────┘                 │          Local store (files)                 │
                                       └──────────────────────────────────────────────┘
```

- **Agent connection** (the harness layer from the overview). Everything Claude-specific lives here: launching, the control protocol, translating frames to normalized events, answering decisions. Nothing above it sees a stream-json frame.
- **Session manager.** Owns session records and lifecycles, the process table, message queues and the event logs.
- **Gate engine.** Pure function from (gate settings, project, tool call) to allow / ask / block. No I/O, heavily tested.
- **Inbox.** Collects pending decisions from all sessions; resolves them when answered or withdrawn.
- **HTTP API.** Serves the built UI, a single SSE stream per tab, and POST actions.
- **Local store.** Files on disk (below).

### The agent-connection interface

```
startSession({ cwd, model, effort?, permissionMode, resumeId? }) -> Connection
Connection.send(text, { mode: 'next' | 'now' | 'later' }) -> messageId
Connection.interrupt()
Connection.answer(decisionId, answer)
Connection.stop()                       // graceful, then process-tree kill
Connection.events: stream of NormalizedEvent
```

Normalized events (the UI and the event log only ever see these):

| Event | From (Claude) |
|---|---|
| `session.ready { sessionId, model, cwd, permissionMode, cliVersion, account }` | `initialize` reply + first `system/init` |
| `state { running \| needs_action \| idle }` | `system/session_state_changed` (#14) |
| `user.message { id, text, queue: queued \| started \| done \| cancelled }` | our send + `command_lifecycle` (#11) |
| `assistant.text { id, text, parentToolUseId? }` | `assistant` text blocks |
| `assistant.thinking { id, text?, tokens }` | thinking blocks, `system/thinking_tokens` |
| `tool.call { id, name, input, parentToolUseId? }` | `assistant` tool_use blocks |
| `tool.result { id, ok, content, structured? }` | `user` tool_result blocks (+ `tool_use_result`) |
| `subagent { toolUseId, taskId, status, description, progress? }` | `system/task_started`, `task_progress`, `task_updated`, `task_notification` (#2) |
| `background { tasks[] }` | `system/background_tasks_changed` (#7) |
| `decision.open { id, kind, payload }` / `decision.closed { id, how }` | `can_use_tool`, `control_cancel_request` |
| `notice { level, text, key? }` | `system/notification`, `system/informational`, `system/status` (compacting), `plugin_install` failures |
| `turn.done { ok, error?, cost?, usage? }` | `result` |
| `session.exited { code, reason }` | process exit |

Unknown frame types are kept in the raw log and ignored by the UI.

### The Claude adapter

- **Binary.** Resolve `claude` on `PATH` per platform (`where.exe` → the `.exe` on Windows; `which` elsewhere), or a path from Sennit's settings. Spawn with `shell: false`.
- **Launch.** `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode <mode> --model <model>`, plus `--resume <id>` when resuming, in the session's working folder. Effort: builder verifies the CLI flag or setting that sets it.
- **Environment.** Inherit the user's environment minus `CLAUDECODE` and `CLAUDE_CODE_*` (so a Sennit started from inside Claude Code doesn't hand children that session's id, messaging socket and entrypoint), except a pass-through list of settings people set on purpose (provider such as `CLAUDE_CODE_USE_BEDROCK`/`_USE_VERTEX`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_GIT_BASH_PATH`, output limits; the list lives in `server/claude/connection.ts`). Unknown `CLAUDE_CODE_*` names are dropped, so internal variables Claude Code adds later never leak. Then set `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` (#14).
- **Initialize.** Register `PreToolUse` with `onFailure: "block"` and an explicit timeout (builder's call, 30 s is ample; Sennit answers in milliseconds). Refuse the session with a clear error if the reply lacks `hook_on_failure_supported: true` or `hooks_applied: true` (#19). Also register whatever hook events the builder finds useful for status (`SubagentStop`, `Notification`, `PreSkillShellCommand`, see Gates).
- **Version.** Read `claude_code_version` from the `initialize` reply. Keep a minimum supported version in one constant (2.1.337 for now): below it, refuse to start sessions and say why; above the last tested version, run normally and show a quiet note in the health strip.
- **Stopping.** Close stdin first; Claude exits on EOF (seen in every probe). If it hasn't exited after a short grace period, kill the process tree: on macOS and Linux spawn each session in its own process group (`detached: true`) and signal the group; on Windows `taskkill /PID <pid> /T /F`. If Sennit itself dies, children see stdin close and exit.

## Projects

- A project is a folder. You add one by typing or pasting its path (a browser can't hand the server a real path from a folder dialog). The server checks that it exists and is a folder, and reads its git root and current branch if it is a repo.
- Projects list in the left column with their sessions under them. Remove a project from Sennit without touching the folder; its session history stays in the store until deleted.
- A project's existing git worktrees (`git worktree list --porcelain`) are offered as working folders for new sessions. Creating worktrees is part 2.

## Sessions

### Starting one

A "New session" form under each project: working folder (project root or one of its worktrees), model and effort, permission mode, and an optional first prompt. The form remembers your last choices per project.

The model list (with effort levels), account and version come from the `initialize` reply (#13, #16), and Sennit caches the latest reply's copy in `settings.json`. Sennit never starts a hidden Claude session just to learn them, because that would run the person's SessionStart hooks unasked. On a first run, before any session has started, the form offers the plain aliases (default, opus, sonnet, haiku) and default effort; the cache fills in after the first session starts. (My call.)

Permission modes offered: default, acceptEdits, plan, auto, dontAsk. Not bypassPermissions in part 1: it isn't proven that Sennit's gates still fire there, and "no permissions at all" is an anti-goal.

The session appears in the list immediately in a `starting` state, and you can type at once; messages queue until Claude is ready (about 4 s). Keeping a warm spare process ready is a later optimisation.

### States (the status dot)

| State | Meaning | Source |
|---|---|---|
| starting | process launching, hooks running | Sennit |
| working | Claude is running a turn | `state running` |
| needs you | a decision from this session is open | open decisions > 0 |
| done (unread) | a turn finished since you last viewed this session | `turn.done` / `state idle` while not viewed |
| idle | nothing happening, read | `state idle` |
| asleep | no process; history on disk; resumes on next message | Sennit |
| error | process exited unexpectedly or start-up refused | `session.exited`, refused initialize |

A session can start a turn without any message from Sennit, when background work finishes (#7). The dot always follows Claude's own state events, never "did we just send something".

### Lifetime and resume

- Every live session is one `claude` process. Processes stay alive while Sennit runs, except that a session idle for a while with no background tasks goes to sleep (stdin closed) to save memory. Sennit's setting, default 30 minutes (builder may tune).
- Sending a message to an asleep session resumes it with `--resume <claude session id>` (#12), about 10 s. The UI shows "waking up…".
- Claude replays no history on resume (#12), so Sennit's own event log is what the conversation view reads, always.
- When Sennit shuts down, it stops all processes. On the next start every session is asleep. A session that was mid-turn is marked "interrupted when Sennit stopped"; any decision it had open is closed as withdrawn. If you quit with turns running, Sennit asks first.
- Sessions can be renamed (default title from the first prompt) and deleted (removes Sennit's log, not Claude's own transcript).

## The conversation (middle pane)

- Your messages; Claude's text rendered as markdown with code highlighting; thinking as a collapsed row when present.
- Each tool call is one action row (`Bash(git status)`, `Edit(src/x.ts)`, `Agent(…)`) that opens to show input and result. Errors are marked.
- Subagent tool calls nest under their `Agent` row (`parentToolUseId`); the `Agent` row shows the subagent's status and progress.
- Background tasks show as a small strip in the session header ("2 background tasks").
- Notices render as inline banners at the point they arrived (level-coloured).
- A decision from this session also appears inline as the same card the inbox shows; answering either resolves both.
- Long conversations must scroll smoothly (virtualise the list; builder's choice of library).

### Typing and steering

- The text box is an ordinary multi-line field: Enter sends, Shift+Enter adds a line, normal copy and paste. (Builder: make Enter-to-send behave with IME composition.)
- While Claude works, **Send** uses priority `next`: the message joins the running turn at the next tool call (#8). It shows as a "queued" chip until `command_lifecycle` reports it started (#11).
- **Stop** sends `interrupt` (#6). Queued messages survive by default and run after; the chip can be cancelled individually (`cancel_async_message`).
- **Interrupt and send** (secondary action, e.g. a menu on Send) uses priority `now` (#9).
- Every message carries a `uuid` so lifecycle and cancellation work.

## The "Needs you" inbox (right pane)

One card component for every decision Claude waits on. All arrive as `can_use_tool` (#1, #3, #4, #17):

| Kind | Card shows | Answers |
|---|---|---|
| Permission prompt | tool, input summary, why Claude is asking | Allow once; Claude's suggested "always allow" rule when offered; Deny with an optional note. The "always allow" button behaves as in the terminal (user's decision): the suggestion goes back unchanged, so it is saved where Claude proposes, and the button names that place, e.g. "Always allow `npm test` here (saved to `.claude/settings.local.json`)". This is the person's explicit choice, not Sennit loosening their setup. |
| Gate ask | the same, plus the gate rule that fired | Allow once; Deny with an optional note |
| Question (`AskUserQuestion`) | each question with its options | single choice, multi-select, free-text "Other"; several questions in one card |
| Plan approval (`ExitPlanMode`) | the plan, rendered | Approve; Reject with feedback |

- Cards are ordered oldest first, each labelled with project and session, with a link that opens that session. Answering never switches the middle pane.
- A card disappears by itself when Claude withdraws the request (`control_cancel_request`, e.g. after an interrupt or a `now` message).
- There is no time limit on answering (#20).
- "Turn finished" is not a card: it shows as the done (unread) dot.
- The tab title shows the open count, `(3) Sennit`. Optional desktop notifications (browser Notification API) when the tab isn't focused, off by default, turned on in settings.
- Several open tabs see the same inbox; the first answer wins and the card closes everywhere.
- Unknown decision kinds (for example an MCP `elicitation`) show as a generic card with the raw request and Allow / Deny, so nothing blocks invisibly.

## Tool gates

### Rules

A gate rule is `{ tool, pattern?, action }`:
- `tool`: a tool name (`Bash`, `PowerShell`, `WebFetch`, an MCP tool name) or the group `shell`, meaning every tool that runs shell commands (Bash, PowerShell, Monitor; the builder keeps this list in one place and checks it against each CLI version's tool list).
- `pattern`: for shell tools only, a command prefix in words, e.g. `git push`, `git reset --hard`, `rm -rf`. Rules for other tools match the tool name alone; `tool` may end in `*` to cover a group (`mcp__github__*`). Patterns on file paths (e.g. "ask before editing `.env`") or URLs are later work. (My call.)
- `action`: **allow** (no opinion: Sennit stays out of the way), **ask** (becomes an inbox card), **block** (denied with a message Claude sees, naming the rule).

Settings: one personal rule list, plus optional per-project lists. All of them are the person's own, so a project may loosen as well as tighten (my call):
1. A project rule with the same `tool` and `pattern` as a personal rule replaces it for that project. That is how you say "in this sandbox repo, `git push` is fine": a project rule `git push: allow`.
2. After that replacement, if several different rules match a call (`git push` and `git push --force`, say), the strictest action wins (block > ask > allow). Changes apply immediately to running sessions, because Sennit evaluates gates in its own code on every callback.

Starter rules for a new install, all **ask**: `git push`, `git merge`, `git rebase`, `git reset --hard`. A settings page lists, adds, edits and removes rules.

### How a call is gated

1. Every tool call, including those inside subagents and those the user's settings already allow, reaches Sennit's `PreToolUse` callback (#4).
2. The gate engine evaluates the rules.
3. Sennit replies:
   - allow → an empty reply (no decision). **Never** `permissionDecision: "allow"`: that would skip the person's own permission prompts, which Sennit must not loosen.
   - ask → `permissionDecision: "ask"`; Claude turns the call into a `can_use_tool` prompt, which becomes a gate-ask card (#4, #17). The card knows which rule fired because Sennit records it when it replies.
   - block → `permissionDecision: "deny"` with a reason naming the rule (#4).
4. If Sennit fails to answer, the call is blocked (`onFailure: "block"`, #19).

The builder should also check whether shell commands run by skills (`PreSkillShellCommand` exists as a hook event) bypass `PreToolUse`, and gate them the same way if so.

### Matching shell commands

Split each command into its simple commands before matching:
- Bash: `;`, `&&`, `||`, `|`, `&`, newlines, `$( … )`, backticks, `( … )` subshells; strip leading `VAR=value` assignments and wrappers such as `sudo`, `env`, `command`, `nohup`, `time`.
- PowerShell: `;`, `|`, newlines, `&` call operator, `$( … )`, script blocks.
- Then match the pattern's words against the program and its arguments, skipping options that come between, so `git -C ../x push origin` matches `git push`. Program names compare without path or `.exe` (`/usr/bin/git`, `git.exe`).

When a command can't be read with confidence (`eval`, `bash -c "$X"` / `sh -c` with expansions, `Invoke-Expression`, `-EncodedCommand`, heredocs feeding a shell, unparseable quoting), any ask or block rule whose program could be involved applies as **ask**. Parsing failure never means allow.

Known limit, stated in the settings page: a script file Claude writes and then runs is opaque to gates. Claude Code's own sandbox and deny rules cover that.

## Notices and health

- Claude's notices (`system/notification`, `system/informational`, compacting status, plugin install failures) appear as banners in their session (#15). The triggers for "Plugins updated" and "Auto-update failed" could not be reproduced headless, so this is plumbing for whatever Claude sends; headless runs may never send the auto-update one.
- Sennit's own **health strip** at the top of the page, computed at start-up and on demand: `claude` found and its version from `claude --version` (supported, newer than tested, too old; a cheap call that runs no hooks), the logged-in account from the cached `initialize` reply (refreshed by every session start; "unknown until a session starts" on a first run), store location writable. This is where "update failed"-style problems surface even if headless Claude stays quiet.

## Local store

Superseded by 2026-12-08-sqlite-store-design.md: this data now lives in sennit.db; only raw.jsonl and server.json remain files.

Location: `~/.sennit/` on every OS, overridable with `SENNIT_HOME` (my call, not discussed). A dot-folder is one easy absolute path that agents in worktrees can be given in part 2, and avoids the space in macOS's `Application Support`, which trips shell commands. The overview's `~/.agent-dashboard/` name is replaced.

```
~/.sennit/
  settings.json                 personal settings: gates, defaults, notifications, sleep timeout, claude path
  projects.json                 projects: id, name, path
  sessions/<sennit-session-id>/
    meta.json                   project, title, cwd, model, mode, claude session id, created, last active, state
    events.jsonl                normalized events, append-only: the conversation's source of truth
    raw.jsonl                   raw frames in and out, for debugging; capped (builder's choice of size and rotation)
```

- Sennit's session id is its own; the Claude session id (needed for `--resume`) is stored in `meta.json`. They differ because a session exists in Sennit before Claude assigns an id.
- Writes are append-only for logs; JSON files are written atomically (write a temp file, rename).
- Part 2 adds artifact folders per project here.

## Running Sennit

- `sennit` is a foreground terminal command, like a dev server. It prints the page link, opens the browser, and logs to the terminal. (My call.)
- **One instance per machine**, because there is one store. On start it writes `~/.sennit/server.json` (pid, port, token), readable only by the user. If that file names a live Sennit, a second `sennit` just opens the browser on it and exits. A stale file (dead pid) is replaced.
- **Quitting:** Ctrl+C in the terminal, or Quit in the page. With turns running, the page asks for confirmation; in the terminal, the first Ctrl+C prints "N sessions are working; press Ctrl+C again to stop them" and the second one stops. Either way, shutdown stops every process (see Lifetime) and removes `server.json`.

## Server and security

- Listens on `127.0.0.1` only, on a fixed default port with fallback to a free one (builder's call).
- A random token per run. `sennit` prints and opens `http://127.0.0.1:<port>/?t=<token>`; the page keeps the token and sends it on every request (header for POST, query for SSE). Requests without it are refused.
- Every request checks `Host` is `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding) and, where present, `Origin` matches (CSRF). POST bodies must be JSON with a size limit.
- One SSE stream per tab carries normalized events, inbox changes and session list changes; on connect it sends a snapshot. POSTs carry actions (send, stop, answer, create session, settings).

## UI

- React + Vite + TypeScript. One client store (builder's choice of library) fed only by the SSE stream; components read from it. The three regions (stream list, conversation, inbox) are independent components that take no layout assumptions from each other, so layouts B and C can rearrange them later.
- Layout A as mocked up in `.superpowers/brainstorm/` (`main-layout.html`): stream list left, conversation middle, inbox right.
- Settings page: gate rules (personal and per project), defaults, notifications, sleep timeout, `claude` path.

## Packaging and repo

- One npm package, `sennit`, with a `sennit` command. Requires a current LTS Node (builder pins the minimum; at least 22). The package ships the compiled server and the built UI.
- **Part 1 ends at "runs from a clone"**: `npm install`, `npm run build`, then `npm link` (or `npx .`) gives the `sennit` command. Publishing to npm (or a work registry), checking the package name is free, and a release workflow come when colleagues start using it. The repo has no remote yet; part 1 still writes the CI workflow file, which runs once the repo is on GitHub. (My call.)
- Repo layout: one package, `server/` and `web/` folders, shared types in one place (builder's call on details).
- Add `.gitattributes` with `* text=auto eol=lf` first.
- The spikes stay in `spikes/` as reference; none of their code is product code.

## Testing

- A **fake Claude**: a small executable script that speaks stream-json and replays scripted scenarios. All automated tests use it; none call the real Claude. The recorded frames in `spikes/stream-json/logs/` are the reference for the shapes, but they are gitignored and contain account details: the committed fixtures are written by hand or scrubbed (no emails, organization ids, session ids from a real account).
- Unit tests for the gate engine and the shell splitters (Bash and PowerShell), with an adversarial table (chained commands, wrappers, options before subcommands, eval, encoded commands, paths and `.exe`).
- Adapter tests against the fake: initialize refusal when `hook_on_failure_supported` is missing, decisions opened and withdrawn, state mapping, resume, interrupt, queued-message lifecycle.
- Store tests: append, reload, crash-safe writes.
- CI on GitHub Actions: Ubuntu, macOS, Windows.
- A short manual checklist against the real Claude per release: one probe per #1-#20 behaviour Sennit relies on, because the protocol is undocumented.

## Left to the builder

Port and fallback; client store and list-virtualisation libraries; markdown and highlighting libraries; sleep timeout default; raw log cap; `PreToolUse` timeout value; how effort is passed at launch; exact repo layout; minimum Node version; extra hook registrations for status; visual details within layout A's mockup.

## Later (not part 1)

Mid-session controls (model, permission mode, effort, reload plugins); attachments; a warm spare session; layouts B and C; project-level gate minimums; parts 2 to 4.
