# Sennit: overview and roadmap

Status: captured from the brainstorming session of 2026-12-05/06. This is the shared picture of the whole product. Part 1 (Foundation) gets its own full design next, in a fresh session, starting from this file.

## What Sennit is

A local web app for running and working across many Claude Code agent workstreams from one nice UI. The main attraction is working with several agents at once without jumping between terminal windows. Gates (human checkpoints and policy) are important but secondary.

The name: sennit is braided cordage made from three or more strands. Many strands, worked into one.

## Where it comes from

Sennit is the next step after the director-kit, which became the `workstreams` plugin (`D:\projects\skills\plugins\workstreams`). There, one "director" Claude session designed features with the user, dispatched lead subagents into git worktrees, relayed their questions, ran the merge queue, handed out test batches and kept a portfolio file. A local web board showed status and collected test marks.

What changes:
- **The director stops being a session.** Leads were subagents only the director could talk to, so the director spent much of its time relaying. In Sennit you talk to any agent directly, and the director's jobs become workflow stages that Sennit's own code runs.
- **Automation becomes gated.** The director did everything automatically, which the user liked. But Sennit will be shared with colleagues at work. Some run agents in very strict sandboxes, or don't want agents merging branches or skipping human code review. Every automatic action becomes a gate each person configures.
- **Artifacts leave the repo.** The director-kit committed specs, plans and charters to main. Sennit keeps them local (below).

## Users and constraints

- The user first, then colleagues at work, each running Sennit on their own machine.
- Colleagues' setups vary. Superpowers may not be installed. Sandboxes and permission settings may be strict. Sennit must never assume the user's own permissions.
- **Cross-platform from the start.** The user develops on Windows, but at work most people use macOS or Linux, and only a few use Windows. Design for all three equally; never treat macOS or Linux as an afterthought. Known traps:
  - **Starting `claude`:** it is `claude.exe` on Windows. Resolve the binary per platform rather than spawning through a shell (the stream-json spike used `shell: true` on Windows as a shortcut).
  - **Stopping sessions:** a session can have child processes. Killing a whole process tree differs per OS (process groups and signals on macOS and Linux, `taskkill /T` or job objects on Windows).
  - **Tool gates must match every shell tool.** On Windows, Claude has a PowerShell tool as well as Bash (Git Bash). A gate on `git merge` has to catch it in both, with each shell's syntax.
  - **Paths:** compare paths without caring about slash style or drive-letter case on Windows (the workstreams lead already has this rule). Use `path` functions; never build paths by hand.
  - **The local store's location:** follow each OS's convention for app data (for example `~/Library/Application Support/` on macOS, `$XDG_DATA_HOME` on Linux, `%APPDATA%` on Windows) or one dot-folder in the home directory everywhere. Part 1 decides.
  - **Line endings:** add `.gitattributes` (`* text=auto eol=lf`) so Windows checkouts don't produce noisy diffs.
  - **Native dependencies:** avoid packages that need a compiler. This machine has none, and colleagues shouldn't need one either.
  - **Tests:** run on macOS, Linux and Windows (CI matrix) once there is code.
- Claude Code only for now. Build with other harnesses (Codex first) in mind: everything Claude-specific sits behind one agent-connection layer (see Decisions).
- **Non-code artifacts stay local and uncommitted by default.** Specs, plans, tickets, test checklists, reviews, research and decisions go in a local store outside the repo, for example `~/.agent-dashboard/projects/<project>/` (name to be updated to Sennit). The user: "there's a lot of tension around AI generated artifacts in repos right now, and until we solve that, the best option is keep them out." It's a default, so it may become a per-project setting.
- Tickets are local too. Tracker integrations (GitHub Issues, Jira) come later.

## Goals, non-goals, anti-goals

Goals:
- Many concurrent Claude sessions in one browser UI, with full everyday text editing (copy, paste, Shift+Enter).
- See what each agent is doing: its actions (`Agent(…)`, `Bash(…)`, waits), subagents and their status.
- Answer Claude's multiple-choice questions and permission prompts from the UI.
- A guided workflow from requirements to a finished PR or merge, modeled on the superpowers workflow, with gates each person can configure.

Non-goals (for now): other harnesses, tracker integrations, layouts other than A, team or multi-machine use.

Anti-goals:
- A terminal emulator in the browser (tried, rejected; see Decisions).
- Tools running with no gates or permissions at all.
- Gates that live only in prompts. A gate a colleague turns off must really be off, and one they turn on must really hold.
- Committing AI-generated artifacts to the user's repos by default.

## Decisions so far

### How Sennit talks to agents: headless sessions over stream-json

Each agent is a headless Claude Code process, driven over its stdin/stdout:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --permission-prompt-tool stdio --permission-mode <mode>
```

Sennit speaks the Agent SDK's control protocol directly, as `github.com/multica-ai/multica` does, without depending on the SDK library. This runs on each person's own Claude login, so no API key is needed. Sennit draws its own chat UI from the events.

Proven in `spikes/stream-json/` (see `FINDINGS.md` there), on Claude Code 2.1.337 on Windows:
- Multiple-choice questions (`AskUserQuestion`) arrive as `can_use_tool` requests with their options. Sennit answers with `updatedInput.answers`.
- Subagents report `task_started`, `task_progress`, `task_updated` and `task_notification` events. Their tool calls carry `parent_tool_use_id`.
- Permission prompts arrive as `can_use_tool` and can be allowed or denied with a message.
- A `PreToolUse` hook callback, registered at `initialize`, fires before **every** tool call. That includes calls the user's settings already allow and calls inside subagents. It can deny a call, or "ask", which turns an allowed call into a normal permission prompt.
- Auto mode works headless. Its classifier approves without any `can_use_tool`, but the `PreToolUse` gate still applies.

Consequences:
- Gates live in `PreToolUse`, not in permission prompts, because in auto mode and for anything a user's settings allow, `can_use_tool` never fires.
- One card component covers permission prompts, gate "ask first" holds and Claude's questions.
- The user's own settings, deny rules, plugins, hooks and output style still load in these sessions. Sennit's gates can only add restrictions on top of a person's own Claude Code settings, never loosen them.
- The control protocol is the SDK's internal wire format, not a documented public API. Check the CLI version and keep the protocol code in one place.
- The original idea of an MCP server for alerts and status is mostly replaced by this control channel. An MCP server is still likely for structured artifact writes in part 2 ("mark ticket done", "add test step"), so only Sennit writes ticket state.

Rejected:
- **A browser terminal** (xterm.js + `@lydell/node-pty`, spiked in `spikes/pty-terminal/`). The PTY worked on Windows, but the user found the experience very poor. Copy and paste didn't work, and the workaround left ghost text and stray characters. Shift+Enter didn't work. Lots of other functionality was missing.
- **Real terminal windows with a dashboard alongside.** It means jumping between windows, which is the thing Sennit exists to avoid.
- **Claude Code's built-in agent view** (`claude --bg`, `claude agents`) as the session host. Every CLI feature works there, but it's a terminal, the gating is weaker, and you'd always work across two windows.
- **The Agent SDK library.** Officially it needs an API key for third-party apps. The raw protocol gives the same control on the user's own login.

### Harnesses

Claude Code only. Write an agent-connection layer whose interface any harness could implement:
- start and resume a session
- send a user message
- a stream of normalized events (text, thinking, tool call, tool result, subagent started/progress/done, turn done, error)
- "decision" requests that wait for an answer: a permission prompt, a gate ask, or a question

### UI: layout A first

Three layouts were mocked up (in `.superpowers/brainstorm/`). The user chose **A, Focus + inbox**, to build first:
- **Left:** streams, grouped by feature, with a status dot (working, needs you, done, idle).
- **Middle:** one conversation, with your messages, Claude's text, action rows that open for details, subagent rows nested under the `Agent` call, and a normal text box.
- **Right:** a "Needs you" inbox that collects every gate, question and review across all streams. Each one can be answered right there, without switching streams.

Layouts B (tiled conversations) and C (workflow board with stages as columns and a conversation drawer) come later behind a **"change layout"** setting. Different colleagues will prefer different ones. So the stream list, conversation and inbox must work from one shared state, and be rearrangeable without rewriting them.

### Sennit runs the workflow, not a lead agent

Sennit's own code runs each stream through its tickets. There is no long-running lead agent. Per ticket:

With per-commit review set to `agent` (`human` skips the agent step; `off` skips both):

```
ticket ─▶ fresh implementer ─▶ commits ─▶ [fresh agent reviewer] ──issues?──▶ fixes ─▶ re-review
                                                  │ clean
                                                  ▼
                                          [human review] ──changes──▶ fixes ─▶ back to review
                                                  │ approved
                                                  ▼
                                             next ticket
```

- Fresh sessions per role, as in superpowers' subagent-driven development.
- Reviews are optional because they cost time, tokens and effort (see Gates). The user first wanted an agent review always, then chose to make it a setting.
- Human review looks at the ticket's whole change (after the agent review, when there is one), not each raw commit (proposal).
- Why code instead of a lead agent: superpowers isn't guaranteed to be installed, the gates have to be real, and tickets are already structured data.

### The workflow

```
 Requirements ─▶ Planning ─▶ Clash check ─▶ Set up streams ─▶ Implementation ─▶ Human testing ─▶ Finalize
                  [gate:      (automatic)    [human picks       [reviews,         + fix loop       PR, or merge
                   plan                       branch layout]     see below]        [final review]  to feature
                   review]                                                                         branch
          ◀──────────────────── Research can be pulled in at any stage ────────────────────▶
```

1. **Requirements.** Make sure the feature is well understood and everyone knows exactly what's being built. Use superpowers' brainstorming and spec writing when installed, and Sennit's own version otherwise.
2. **Planning.** Break the work into parts and generate work tickets, especially marking pieces that can run concurrently. Gate: human review of the plan.
3. **Clash check.** As in the director-kit: two concurrent streams must not both change the same file or logic. That's the charter's `CODE-AREAS` with `adds` / `changes behavior`, plus `DRIFT:` lines.
4. **Set up streams.** With human input, choose either a feature branch whose worktrees merge back into it, or individual streams that each become a PR to main. Create branches and worktrees.
5. **Implementation.** The stream runner above. Implementers also write a human checklist for final end-to-end testing.
6. **Human testing and fix iteration.** Work through the checklists, send failures back as fixes, and repeat.
7. **Finalize.** Generate a PR, or merge back to the feature branch, depending on the plan chosen in step 4.
- **Research** is a separate workflow that can be pulled into any stage when needed.

### Gates

Every gate is a per-person setting, enforced by Sennit's code:

| Gate | Stage | Options |
|---|---|---|
| Plan review | Planning | ask / auto |
| Branch layout | Set up streams | human picks |
| Per-commit (per-ticket) review | Implementation | human / agent / off |
| Final review | Testing and fix loop | human / agent / both |
| Finalize (PR or merge) | Finalize | ask / auto / off (e.g. never merge) |
| Tool gates | every tool call | auto / ask / off per rule (e.g. `git merge`, `git push`) |

Agent review is optional, like every other gate: reviews eat time, tokens and effort. Any combination of the two review settings is allowed, including no agent review at all (per-commit `off` with final `human`). The user decided this on 2026-12-06, after first wanting an agent review always.

### Emulating superpowers

The superpowers workflow is very good, and Sennit should carry as much of it as possible as its own built-in instructions and code:

| Superpowers | Sennit |
|---|---|
| brainstorming, then a written spec | Requirements stage |
| writing-plans (small tasks with exact files and steps) | Planning stage, producing tickets |
| subagent-driven development (fresh implementer per task, review, fix loop) | the stream runner |
| test-driven development, verification before completion | in the implementer's instructions |
| finishing a development branch | Finalize stage |

Write Sennit's own prompts based on the process, rather than copying superpowers' text, unless its license allows copying. Superpowers' skills save to `docs/superpowers/...` and commit by default, so when Sennit uses an installed superpowers skill, its prompts must redirect output to the local store.

## Roadmap

Each part is usable on its own and gets its own design round.

1. **Foundation.** Layout A with any number of Claude sessions: chat, action rows, question and permission cards, subagent status, the "Needs you" inbox and tool gates. The main attraction, on its own.
2. **Workflow.** Requirements, planning and tickets, the clash check, stream setup, and the stream runner with reviews and gates. The local artifact store.
3. **Testing and finalize.** Test checklists, test marks, the fix loop, final review, PR or merge.
4. **Research.** A session type startable from any stage. It may come earlier, since it's mostly a special session.

Later: layouts B and C behind "change layout", tracker integrations, Codex and other harnesses.

### Carried into part 2's design round

Noted 2026-12-07, when the user chose to clear small tickets before starting part 2:

- **Tool group gates** (`docs/tickets/2026-12-07-tool-group-gates.md`). "Ask before file changes" and the like use the same gate machinery as part 2's review gates. Design them together, not as a separate ticket first.
- **Child processes outliving Sennit on Windows** (`docs/tickets/2026-12-07-child-process-outlives-sennit-windows.md`). Part 2 runs many sessions across worktrees, so orphaned `claude` processes would pile up. Settle the approach (a Job Object needs a native helper or similar) as part of part 2.
- **Still open, from this overview:** Sennit's own brainstorming and planning prompts with and without superpowers installed; the local ticket format and how the clash check reads it; creating worktrees and branches (part 1 only lists existing ones); how an implementer → reviewer → fix loop looks in the UI (a stream in the sidebar, or a board).

## Open questions for part 1

To settle in part 1's design:
- **Projects.** One repo per Sennit window, or several projects in one UI? How is a project added?
- **Starting a session.** Working folder, model, permission mode, effort, and a first prompt or a blank chat?
- **Persistence.** Do sessions survive a Sennit restart (`--resume <session id>`)? What does Sennit store, and where in the local store?
- **Inbox card types and their answers.** Permission prompts, gate asks, questions (including free-text "Other" and multi-select), and "turn finished" notices?
- **Interrupting and steering.** Interrupt a running turn, and send messages mid-turn. Multica injects queued messages through hook callbacks; a control-protocol `interrupt` also exists.
- **Tool gate configuration.** Where gate settings live (per user, per project), the rule format, and whether a project can set a minimum that a person can't loosen.
- **The user's own plugins inside Sennit sessions.** Sessions load whatever the person has installed, for example superpowers' "using-superpowers" injection. Does that clash with Sennit's own prompts, and should Sennit pass flags to control what loads?
- **Local security.** A localhost server that can approve tool calls must not be reachable by other web pages (CSRF, DNS rebinding). Use a session key like the brainstorming companion does, and bind to 127.0.0.1.
- **Tech stack.** Proposed: TypeScript on Node for the server, since the user's existing tools (the workstreams board, the spikes) use it. The UI framework is still open.
- **Startup cost.** Each headless session takes about 4 seconds to start (the user's SessionStart hooks run first). Consider keeping a warm session ready, as multica does.

## References

- `spikes/stream-json/`: control protocol probe, `FINDINGS.md` and raw logs. The Agent SDK package there is only for reading its type definitions (`sdk.d.ts`, `sdk-tools.d.ts`), the best reference for the wire format.
- `spikes/pty-terminal/`: the rejected browser terminal.
- `.superpowers/brainstorm/`: layout mockups (`main-layout.html`).
- `D:\projects\skills\plugins\workstreams`: the director-kit's successor. Its director skill, lead charter, portfolio format and board server are prior art for the workflow, the clash check and the testing board.
- `github.com/multica-ai/multica`: `server/pkg/agent/claude.go` and `claude_supplement.go` for a working stream-json and control-protocol client (Go).
