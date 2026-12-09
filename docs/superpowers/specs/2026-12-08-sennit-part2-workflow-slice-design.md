# Sennit part 2, first slice: one feature, start to finish (design)

Status: brainstormed with the user on 2026-12-08. Builds on `2026-12-06-sennit-overview.md` (the whole product) and `2026-12-06-sennit-part1-foundation-design.md` (what exists). Read both first.

## Intent

Part 2 is the workflow: Sennit takes a feature from "here's what I want" to committed, reviewed work on a branch, by running fresh Claude sessions for each role itself, with every automatic step behind a gate each person configures. There is no lead agent; Sennit's code runs the workflow (overview, "Sennit runs the workflow").

Part 2 as a whole is too big to land at once. This first slice runs one feature end to end in **one** stream:

```
requirements chat ─▶ planning ─▶ [plan review gate] ─▶ task 1 ─▶ task 2 ─▶ … ─▶ branch with all tasks approved
                                   you tweak tasks       each task: implementer ─▶ [agent review ⇄ fix] ─▶ [human review]
```

Why this slice first (the user's agreement): it is the smallest thing a colleague can use at work, and it builds every piece the parallel version needs except the clash check and multiple streams.

## A standing rule for this design

How we develop Sennit is not how Sennit works for its users (the user, 2026-12-08). Our committed `docs/tickets/`, `npm run tickets` and superpowers specs are our workflow. Lessons from them may shape the product only after being made generic; they are never the design by default.

## Goals

- Start a feature in a project, talk requirements through with Claude, and get a spec saved in Sennit's store.
- A fresh planning session turns the spec into tasks. You review and tweak the tasks before anything runs (the plan review gate).
- Sennit runs the tasks in order in a worktree it creates for the feature, one fresh session per role per task, with agent and/or human review per the person's gate settings.
- Human review shows a read-only diff of the task's change inside Sennit.
- Tool group gates (a `files` group) and the Windows orphaned-process fix land in this slice, since both were carried into part 2's design round.

## Non-goals (this slice)

- More than one stream per feature, the clash check, branch layouts (feature branch vs per-stream PRs). Next slice.
- Human testing checklists, the fix loop after testing, final review, opening a PR or merging (part 3). The slice ends with the branch holding approved work; the person takes it from there with their own tools.
- Research sessions (part 4).
- Jira or any tracker integration. A person can paste a Jira ticket's text as the feature's starting point; a read integration later plugs in at that same point.
- Inline review comments on the diff (a later step after the read-only diff).
- Layouts B and C.

## Anti-goals

- Agents changing task status or marking their own work done. Only Sennit moves status, from what it observes.
- AI-generated artifacts written into the user's repo. Specs, tasks and reviews live in `~/.sennit/`. The only things in the repo are the code commits on the feature's branch.
- Touching the person's own checkout. Feature work happens in a worktree; the project folder's branch and working tree are never switched or modified.
- A workflow that silently changes when the person updates or installs superpowers (see Prompts and their upkeep).
- Gates that are only instructions in a prompt (overview anti-goal). Every gate here is enforced by Sennit's code.

## Approaches considered

How agents hand their work (spec, tasks, review results) back to Sennit:

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Sennit-hosted tools over the existing control channel (`sdkMcpServers` in `initialize`, calls arrive as `mcp_message` control requests) | Calls are validated the moment they arrive and a bad one returns an error Claude fixes in the same turn; no extra process; nothing written outside the worktree (matters for strict sandboxes); agents only get the tools Sennit chooses, so no "set status" tool exists. Costs more reliance on the undocumented control protocol, and is unproven: needs a spike. |
| B (fallback) | The same tools in a separate MCP server process passed with `--mcp-config`, talking to Sennit over localhost with a key | Standard, documented MCP. But a second process per session (more child processes to clean up on Windows) and a local endpoint to secure. |
| C | Agents write markdown/JSON files to a store folder; Sennit reads them at turn end | Simplest, but strict sandboxes may block writes outside the worktree, bad output is found only after the turn, and agents could edit what they shouldn't. |

The user chose **A, spike first, fall back to B** if the spike fails.

Also considered, for where the work happens: a branch switched in the project folder (rejected by the user: it changes the person's checkout under them) vs a worktree per feature (chosen).

For the UI: every session of a feature listed in the sidebar (rejected: long features swamp the sidebar) vs a feature home (chosen), refined by the user into a split view (below).

## Spikes before building

**All three ran on 2026-12-08; results below, details in each `FINDINGS.md`:**

1. **Sennit-hosted tools: A works** (`spikes/sdk-mcp/FINDINGS.md`). Register `sdkMcpServers: ["sennit"]` in `initialize` on every spawn and resume; answer `mcp_message` control requests (JSON-RPC `initialize`, `notifications/initialized`, `tools/list`, `tools/call`) with `{mcp_response: …}`. Tools appear as `mcp__sennit__<tool>`, are deferred behind ToolSearch on first use (so the briefs name them), pass through the `PreToolUse` gate, work from subagents and after resume. Spawn with `--allowedTools mcp__sennit__<tool>,…` so they never raise a permission card. B is not needed.
2. **Windows cleanup: Job Objects via `koffi` work, no compiler** (`spikes/job-object/FINDINGS.md`). Root cause: Node puts children in libuv's job with silent breakaway, so grandchildren escape. Fix: per session create a kill-on-close job and assign `child.pid` right after `spawn()`; close it in `stop()` and on exit, even when Claude exited on its own. If koffi fails to load, fall back to `killTree` and log it. Windows only. No server self-job: a job's members cannot leave it, so it would capture the browser Sennit opens; per-session jobs alone cover a server crash because the OS closes the server's job handles. Known trade-off: a GUI app Claude starts inside a session (a browser not already running, VS Code) joins that session's job and dies when the session stops or sleeps.
3. **Role briefs and plugins** (`spikes/role-brief/FINDINGS.md`). Without a brief, superpowers took over every run and twice committed a spec to the repo. `--append-system-prompt-file` carries the brief (never echoed in the stream) and held 10/10. Rules only in the brief leak (a read-only `git ls-files` despite "never run git"), so anything that matters is a code gate. `--disable-slash-commands` is rejected (removes every skill, still leaks superpowers' startup text). **The user's decision: block the `Skill` tool in every workflow session**, as a built-in `PreToolUse` rule, so Sennit controls the workflow. SessionStart `hook_response` frames must not render as chat.

The original spike briefs, for reference:

Each is short and throwaway, in `spikes/`, with a `FINDINGS.md` like `spikes/stream-json/`.

1. **Sennit-hosted tools (decides A or B).** Register an SDK MCP server named `sennit` at `initialize`, answer the MCP handshake and `tools/list` over `mcp_message`, and confirm: Claude sees and calls the tools; a tool error reaches Claude and it retries; calls from subagents arrive too; the tool calls pass through the `PreToolUse` gate like any other; it survives `--resume`. Use `spikes/stream-json/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (`McpSdkServerConfig`, `sdkMcpServers`, `mcp_message`) as the wire reference. If any of these fail, use B.
2. **Windows process cleanup.** Put each `claude` process in a Windows Job Object set to kill its processes when the job closes, called from Node through an FFI library that ships prebuilt binaries (try `koffi` first; no compiler may be needed, per the overview). It must kill a `sleep 300` started through Claude's Bash tool (Git Bash) when the session is stopped and when the Sennit server is killed outright. See `docs/tickets/2026-12-07-child-process-outlives-sennit-windows.md` for the failing case and its test-first note. If no prebuilt-binary route works, come back to the user before adding a native build step.
3. **Role briefs and the person's own plugins.** Confirm `--append-system-prompt-file` carries a role brief in headless sessions. Then check what an installed superpowers does to a workflow session (its session-start injection pushes Claude to use its own brainstorming and plan skills, which write to `docs/superpowers/` and commit). Find the lightest control that keeps workflow sessions on Sennit's process: the brief's own instructions, `--disable-slash-commands`, or turning a plugin off for one session via `--settings`. Report what each does; the user decides if it means overriding a person's plugins.

## Features

A **feature** is new in this slice: a piece of work in a project that goes through the workflow. Plain chat sessions stay exactly as they are.

- **Start one** with a "New feature" action under a project: a title and an optional starting text (what you want, or a pasted Jira ticket). That opens the requirements chat.
- **Stages** shown for a feature: Requirements, Planning, Running, then Testing and Finalize shown greyed out as "coming later" (part 3).
- **State** lives in Sennit's server as a per-feature state machine, saved to the store after every transition and driven by session events and the person's actions. On a Sennit restart, a feature that was running comes back **paused** with a Resume button; Sennit never resumes agent work on its own after a restart (my call: a restart is often the person stopping things on purpose).
- **Pause and resume** a running feature at any time from its panel. Pausing interrupts the live session and holds the queue.
- **Delete** a feature: removes its store folder and, after asking, its worktree. The branch is kept (it holds work); the dialog says so.

### Stage by stage

1. **Requirements.** An ordinary Sennit chat, started in the project folder with the requirements brief. You and Claude work out what's being built. When you agree, Claude saves the spec with `save_spec`. The spec appears in the panel; you can keep talking and Claude can save a revised one. A **Plan it** button moves on. (My call: an explicit button, not automatic on save, so a draft save never starts planning.)
2. **Planning.** A fresh session, in the project folder, with the planning brief and the spec. It returns tasks with `save_tasks`; Sennit validates them (below) and rejects bad ones back to Claude. Then the **plan review gate**: `ask` puts a card in the inbox and opens the task list for editing; `auto` goes straight on.
   **Going back** (my call). Until the run starts, the feature can go back: **Re-plan** starts a fresh planner, and **Back to requirements** reopens the requirements chat so the spec can be revised. A later `save_tasks` replaces the task list. If you've edited tasks by hand, Sennit asks before replacing them. Once the run starts, stages only move forward in this slice; changes to a running plan are made by editing waiting tasks.
3. **Running.** When the run starts, Sennit creates the feature's branch and worktree (below), then works through the tasks in order.

### The task runner

Per task, in the feature's worktree:

```
fresh implementer ─▶ finish_task ─▶ [agent review] ──issues──▶ fresh fixer ─▶ re-review (max 3 rounds, then ask you)
                                          │ clean / skipped
                                          ▼
                                    [human review] ──request changes + note──▶ fresh implementer ─▶ back to review
                                          │ approved / skipped
                                          ▼
                                      next task
```

- **Implementer:** gets the implementer brief, the spec, the task and the summaries of earlier tasks. It works test-first and commits on the feature branch. It ends with `finish_task` (a short summary). Sennit then checks for itself: there are new commits since the task started, and the working tree is clean. If not, Sennit sends one follow-up message in the same session ("commit your work" / "nothing was committed"), and if it still isn't right, the task goes to **needs you** with the reason.
- **The task's change** is `git diff <start>..<end>`, where Sennit records `HEAD` when the task starts and when it's approved. This is what the reviewer and the diff view show.
- **Agent reviewer:** a fresh session with the reviewer brief, the task and the diff. It returns `report_review` with either `clean` or a list of issues (each with file, what's wrong, severity). Issues go to a **fresh fixer** (implementer brief plus the issues). Three rounds without a clean review stops and asks you (my call; it stops endless token spend).
- **Human review:** the task shows **your review**, an inbox card appears, and the diff opens. **Approve** moves on. **Request changes** takes a note and starts a fresh implementer with the task, your note and the diff so far, then goes back through review.
- **Fresh sessions** per role, per round, as in superpowers' subagent-driven development. Each is a normal Sennit session tagged with its feature, task and role, so its chat, cards and gates work as today.
- **No skills in workflow sessions** (the user's decision, after spike 3): every workflow session gets a built-in Sennit gate that blocks the `Skill` tool, with a reason telling Claude to follow its Sennit brief. Plain chat sessions are unaffected.
- **Read-only roles:** requirements, planning and reviewer sessions get a built-in Sennit gate that blocks the `files` group, so they can't edit the repo through Write/Edit (my call). Shell commands are not covered, as with every `files` rule; the brief says not to change files.
- **A failed session** (crash, error, refused start) puts the feature in **needs you** with the reason and a Retry button. Nothing retries on its own.
- **A turn that ends without the role's tool call** (my call). An implementer may stop to ask you something; a planner or reviewer may stop short. Sennit doesn't guess which: the task (or stage) goes to **needs you** with the reason "stopped without finishing", an inbox card says "Claude stopped without finishing" and links to the chat. You reply in the chat as normal, and the flow continues when the tool is called. A **Nudge** button sends a standard "finish by calling `<tool>`" message. No automatic nudging.
- **What you can do in needs you** (my call). Whatever the cause (review limit reached, nothing committed, session failed, turn ended without the tool), the task offers:
  - **Retry**: a fresh session for the same role.
  - **Request changes…**: a note, then a fresh implementer.
  - **Approve anyway**: counts as your human approval. This is also how you take over by hand: commit in the worktree yourself, then approve.
  - **Edit task**: change its text, then Retry.
  - **Skip**: mark it skipped and move on; its commits stay.
- **Request changes, and rounds** (my call). After Request changes the task goes back through the whole configured review (agent then human, if that's the setting). The three-round agent-review limit counts per pass through review, so it resets after your note.
- **Review severity** (my call). The reviewer marks issues `important` or `minor`. Only `important` issues send the task to a fixer. `minor` issues are recorded and shown to you in the review tab, but count as clean. This keeps nitpicks from using up rounds.
- **Pause, resume and restart** (my call). Pausing interrupts the live session and records which task, role and round was running. Resume sends that same session (waking it if asleep) a standard "Sennit paused you; carry on with the task" message. Sennit never resets the worktree or discards commits or uncommitted edits. If the session can't resume, the task goes to needs you.
- **The end of the slice:** all tasks approved → the feature shows "Branch `<name>` has all N tasks approved" with the branch and worktree paths. PR or merge is the person's job until part 3.

### Branch and worktree

Superseded by 2026-12-08-clone-per-feature-design.md: features now run in clones.

- When the run starts, Sennit creates branch `sennit/<feature-slug>` from the project's current `HEAD` and a worktree for it at `~/.sennit/worktrees/<project-id>/<feature-slug>` (the user's choice of location). Project id rather than name, since projects can be renamed (my call).
- **Preparing the worktree** (the user's choice, 2026-12-08). A new worktree is a clean checkout, without the project folder's ignored files (`.env`, `node_modules`, `.claude/settings.local.json`). Sennit:
  1. honours the project's `.worktreeinclude`, as Claude Code does for its own worktrees: a file in the project root in `.gitignore` syntax; ignored files that match are copied from the project folder into the new worktree; tracked files are never copied. No file, nothing copied. Match Claude Code's documented behaviour (https://code.claude.com/docs/en/worktrees, "Copy gitignored files into worktrees"), including its note on `**/` patterns inside ignored directories;
  2. runs the project's optional **setup command** (a per-project setting, empty by default, e.g. `npm install`) once in the new worktree, shown as a step in the panel with its output; a failure puts the feature in needs you, with Retry and "Continue anyway".
- Considered and rejected: the worktree inside the repo (e.g. `.claude/worktrees/<feature>`). Node's parent-folder lookup would find the main `node_modules`, but it hides missing dependencies, the repo's own tools (test runners, linters, search, watchers) see a second copy of the code, and the repo's `CLAUDE.md` loads twice. Claude Code already shares approvals (except on Windows) and auto memory across all worktrees of a repo wherever they live.
- If the project folder is a subfolder of its git root, the worktree covers the whole repo and sessions run in the matching subfolder inside it.
- If the branch or folder already exists, Sennit stops and asks; it never reuses or overwrites one silently.
- Paths are built with `path` functions only and compared case- and slash-insensitively on Windows (overview's cross-platform rules).
- Creating worktrees here is the same building block parallel streams will use later.

## Tasks

A task is data Sennit owns for its own workflow. It is not a ticket in the human sense and not 1:1 with Jira (the user's conclusion, 2026-12-08). Start simple and change it once colleagues have used it (the user's call).

Fields:

| Field | Purpose |
|---|---|
| `id`, `order` | Sennit's |
| `title` | one line |
| `now` | the current state the task starts from |
| `want` | what should be true when it's done |
| `doneWhen` | how to tell it's done; checks the reviewer can verify |
| `testFirst` | the failing test to write first, when there is one |
| `areas` | files or code areas it adds or changes (shown now; the clash check reads it in the next slice) |
| `dependsOn` | ids of tasks that must finish first |
| `status` | only Sennit writes it: `waiting`, `implementing`, `agent_review`, `fixing`, `your_review`, `approved`, `skipped`, `needs_you` (with a reason: review limit, nothing committed, session failed, stopped without finishing, setup failed) |
| `startCommit`, `endCommit`, `sessions`, `reviews` | Sennit's record of the run |

Lessons taken from how we track Sennit's own work, made generic: keep "now" and "want" apart so agents don't guess either; ask for the test first in the task itself; keep status as data, never prose; one glance shows where everything stands (the task panel). Not taken: our file format, our folder, hand-writing tickets.

Validation on `save_tasks` (errors go back to Claude): at least one task; every task has a title, `want` and `doneWhen`; `dependsOn` refers to existing tasks, with no cycles; order respects dependencies. In this slice tasks run one at a time in order, so `dependsOn` is checked and shown but doesn't schedule anything yet.

**Editing** happens in Sennit's UI, never by editing files: change any text field, reorder (dependencies permitting), add, delete. Tasks that are approved, or currently running, are locked. Editing waiting tasks is allowed while the feature is paused.

## Sennit's tools for agents

Offered per role through the chosen transport (A or B). Agents get only their role's tools.

| Tool | Role | Effect |
|---|---|---|
| `save_spec(markdown)` | requirements | saves or replaces the spec |
| `save_tasks(tasks)` | planning | validates and saves the task list |
| `finish_task(summary)` | implementer, fixer | the implementer says it's done; Sennit then checks commits itself |
| `report_review(result, issues[])` | reviewer | `clean` or issues, each `important` or `minor` |

None sets a task's status or touches another feature. Tool inputs have JSON schemas, and the server validates them again (never trust the schema alone).

## Prompts and their upkeep

- **Sennit's own prompts, always**, even when superpowers is installed. The reasons: colleagues get the same process whatever they have installed; output goes straight to the store with no redirects; the prompts fit Sennit's stages. (Agreed with the user.)
- One brief per role, as files in the repo (`server/workflow/prompts/requirements.md`, `planning.md`, `implementer.md`, `reviewer.md`; the builder may adjust the folder). Each is passed with `--append-system-prompt-file` (pending spike 3).
- **Adapted from superpowers where it helps.** Superpowers is MIT-licensed (checked in 7.0.2), so its text may be copied and adapted with its copyright notice kept. The overview assumed rewording from scratch; that's no longer needed. Map: requirements ← brainstorming; planning ← writing-plans; implementer ← subagent-driven-development's implementer, test-driven-development, verification-before-completion; reviewer ← requesting-code-review / the spec and quality reviewer prompts.
- Each prompt file starts with a comment naming its sources and version, e.g. `adapted from superpowers 7.0.2: brainstorming`. A `THIRD_PARTY_NOTICES.md` at the repo root carries superpowers' MIT notice.
- **Upkeep (how we build Sennit, not a product feature):** a recurring check ticket in our `docs/tickets/`, set off when a newer superpowers version appears in the plugin cache rather than on a calendar. A small script (`scripts/superpowers-diff.ts` or similar) lists what changed in the mapped skills between the recorded version and the new one. We decide what to adopt and bump the version noted in each prompt. Sennit's prompts never change because a person updated superpowers.
- **What's in this slice** (my call): the prompt files with their source notes, and `THIRD_PARTY_NOTICES.md`. The diff script and the check ticket are a separate small chore, not part of the product plan. Detection is by `npm run tickets`: it prints a line when the plugin cache holds a newer superpowers version than the prompts record.

## Gates

Workflow gates are per-person settings with optional per-project overrides, stored like tool gates in `settings.json`, edited on the Settings page, enforced by Sennit's code. They share the inbox card component with tool gates but not the enforcement: a tool gate answers a `PreToolUse` callback; a workflow gate is a point where Sennit's runner pauses between sessions.

| Gate | Options | Default (my call) |
|---|---|---|
| Plan review | ask / auto | ask |
| Task review | off / agent / human / agent then human | agent then human |

Workflow gate settings are **followed live**, like tool gates (my call): a change on the Settings page applies to running features from their next gate point. `feature.json` doesn't snapshot them. The panel shows the setting in force; there is no per-feature override in this slice.

The overview's three per-commit values (human / agent / off, where `agent` meant agent then human) are split into four so an unattended run (agent only) is possible. The user liked the director doing everything automatically; colleagues may not. Final review and Finalize are part 3.

### Tool group gates

From `docs/tickets/2026-12-07-tool-group-gates.md`. A rule's `tool` may be the group `files`: Write, Edit, NotebookEdit and MultiEdit. The list lives next to the `shell` group in `shared/tools.ts`, checked against each CLI version's tool list like `shell`. When a group rule and a single-tool rule both match a call, the strictest action wins, the same as rules combine today. The Settings page offers `files` with a hint naming the tools it covers and the limit: shell commands can still write files. A `files` rule has no pattern in this slice (path patterns remain later work).

## UI

### Sidebar

A feature is one row under its project: a status dot and a line saying what it's doing ("task 2/4 · agent review", "your review", "planning"). Plain chat sessions list as today. The feature's own sessions don't appear in the sidebar.

### The feature view: chat left, task panel right

Selecting a feature fills the middle column with two parts (the user's design, 2026-12-08). At 1920 wide the middle is about 1340px and the chat is capped at 660px (`--column-max`), so the panel fits beside it.

- **Left: a chat.** It follows the feature's live session by default (the requirements chat, the planner, the current implementer). Any session link in the panel swaps it. It's the normal conversation view with a header naming the task and role.
- **Right: the task panel.** Feature title; the stages; links to the spec and the plan, the branch name and the review setting; then the task list, each task with its status and links to its sessions (implementer, review rounds, fixers) and its diff. Links to the requirements and planning chats at the bottom. Pause / Resume and Delete live here.
- **Before running**, the task list is editable in place, with a **Start** button.
- **In review**, the left side gets tabs **Diff · Implementer · Agent review** for that task, opening on Diff. **Approve** and **Request changes…** sit on the task in the panel.
- **Narrow screens** (e.g. a 1366 laptop, middle about 786px): the panel folds into a "Tasks" button that slides the panel over the chat. The builder picks the breakpoint.
- The spec and plan open in the left area as rendered markdown.

The mockups the user agreed to are in `.superpowers/brainstorm/5019-1796747735/content/` (`feature-split.html`).

### The diff

Read-only, per file, unified, with added and removed lines coloured, from `git diff <start>..<end>` run by the server in the worktree. File headers with `+n −m`, collapsible. Binary files and very large files show a line saying so instead of content (builder picks the limit). Syntax highlighting inside the diff is optional.

### Inbox

New card kinds: **plan review** (opens the task list) and **task review** (opens the task's diff). They carry the feature name. Tool gate cards from a feature's sessions say which feature, task and role they came from. Answering never switches the middle pane, as today; the card's link does.

## Local store

Superseded by 2026-12-08-sqlite-store-design.md: this data now lives in sennit.db; only raw.jsonl and server.json remain files.

```
~/.sennit/
  projects/<project-id>/features/<feature-id>/
    feature.json        title, stage, state machine state (including what was running when paused), branch, worktree path, base commit, created
    start.md            the starting text (e.g. a pasted Jira ticket)
    spec.md             latest spec; earlier versions kept as spec.<n>.md
    tasks.json          tasks with status and run record
    reviews/<task-id>-<round>.json   agent review results
  sessions/<session-id>/meta.json   gains feature id, task id and role for feature sessions
  worktrees/<project-id>/<feature-slug>/   the feature's worktree
```

JSON written atomically, as in part 1. Deleting a project from Sennit keeps its features' store folders until deleted, as sessions are today.

## Windows process cleanup

From `docs/tickets/2026-12-07-child-process-outlives-sennit-windows.md`, settled by spike 2. Part 2 runs several sessions per feature, so orphaned processes would pile up. Goal: nothing a session started survives the session being stopped or Sennit exiting, including when Sennit is killed outright. There is no server self-job (its members could not leave it, so it would capture the browser Sennit opens); per-session jobs cover a crash because the OS closes the server's job handles. Trade-off: a GUI app Claude starts inside a session (a browser not already running, VS Code) joins that session's job and dies when the session stops or sleeps. macOS and Linux keep the process-group approach part 1 uses; the test-first case in the ticket runs on all three.

## Testing

- The existing fake Claude (`test/fake-claude/`) grows a scripted role mode: it can call Sennit's tools, make commits in a temp repo, and report reviews, so the runner's state machine is tested end to end without a real `claude`.
- The state machine is tested as a pure module: every transition, the 3-round review limit, restart → paused, failures → needs you.
- Task validation, the `files` group, and worktree creation (in a temp repo; existing branch or folder → refusal) get unit tests.
- UI: component tests as today, plus a browser screenshot check of the split view at 1920 and 1366 wide (jsdom can't check layout; see the project's screenshot harness).

## Left to the builder

- Module layout on the server (e.g. `server/workflow/`), the state machine's internal shape, and how the runner subscribes to session events.
- Exact wording of briefs, within the mapping above.
- Diff rendering library or a small hand-written renderer (no native dependencies).
- Breakpoint for folding the panel; size limits in the diff view.
- Model, effort and permission mode for workflow sessions: start from the project's new-session defaults (my call); per-role choices can come later.

## Later

- Next slice: parallel streams, the clash check (reads `areas`), branch layouts, more than one worktree per feature.
- Part 3: test checklists from implementers, testing and fix loop, final review, PR or merge.
- The visual companion inside Sennit: the user wants it; it fits the requirements stage, letting Claude show mockups in a browser view while you talk. A candidate right after this slice.
- Inline review comments on the diff.
- **Allowing chosen skills in workflow sessions** (the user, 2026-12-08, for future consideration): a setting where a person allows specific skills (e.g. frontend-design for implementers), with a compatibility check that a skill won't take over the workflow (for example: it doesn't write to the repo outside the task, doesn't commit on its own terms, doesn't start its own process). Also possible later: turning a plugin off per workflow session with `--settings '{"enabledPlugins":{"<name@marketplace>":false}}'` (proven clean in spike 3).
- Jira read integration feeding a feature's starting text.
