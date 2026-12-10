# Background tasks: see them, read them, stop them

Ticket: `docs/tickets/2026-12-08-see-background-tasks.md`. Mockups: `.superpowers/brainstorm/16696-1796884496/content/tray-states.html` (local, not committed).

## Why

Today a session's header shows a chip such as "1 background task" and nothing else. You can't tell which task it is, what it's printing or how long it has run, and you can't stop it. The user often misses the chip at the top, and one is showing a stale count right now.

Background work is what makes "is this session really done?" hard to answer. A finished background task can start a turn on its own (FINDINGS #7). And the user often has things running in the background, such as dev servers, watchers or long agents, that must survive interrupting a turn.

## Goals

- **Stop ends the turn, nothing else.** Background shells, monitors and agents keep running after Stop. Each task is stopped on its own, from the list.
- **A tray just above the message box** lists the session's background tasks. It replaces the header chip.
  - Running tasks show what each one is, its kind, how long it has run, and a Stop button.
  - A shell or monitor row opens to show its latest output.
  - An agent row opens that agent in the subagent panel.
- **Finished tasks stay**, dimmed, under a folded "Finished (N)" line, each with done/failed/stopped and Claude's one-line summary.
- **Clear** hides finished rows. It's in the tray and also on the subagent panel's finished agents, and it survives a reload or restart.
- **The count is honest, and nothing dies unseen.**
  - Tasks Claude flags `ambient` are left out of the "N running" count. The SDK says that's every live-update watcher, requested or auto-started.
  - They show in the tray on their own muted **"Watching (N)"** line, each with Stop (user's decision).
  - They still keep the session awake, so a watcher the user asked for is never killed silently by sleep.
  - The stale chip's likely cause is an unseen ambient watcher keeping the process awake (see Constraints). The fix is that it becomes visible and stoppable.

## Non-goals

- `/clear` handling. Sennit doesn't recognise `/clear` today. The user suspects the CLI starts a fresh session on `/clear`, and whether Sennit should just start a new session then is a question for later. File it as its own ticket. When that work lands, it can reuse this design's Clear marker.
- Showing an agent's output in the tray. The subagent panel already does that.
- Bringing back output from a previous Claude process after a restart. Live output is only read while the task's own process is alive.
- Changing what Sennit's own workflows do on interrupt. They keep stopping everything (see Design).

## Anti-goals

- **Stop must not kill background work.** If it does, this has failed, however nice the tray looks.
- **No stale count.** A tray that says "running" about something that isn't running is worse than no tray at all.
- **Clear must never hide a running task.**

## Constraints and facts

- **The protocol contract is the SDK type file** `spikes/stream-json/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (0.3.337). The CLI is 2.1.339. Per the user, a patch-level gap is not a risk, so there's no probe.
- **`initialize` takes `perTaskStopAffordance: true`.** With it, an interrupt on an open-input session spares background agents and workflows. Without it, an interrupt kills them. Background shells already survive an interrupt (FINDINGS #7). The flag is fixed once per CLI process (the first client to attach wins), so it applies to new and resumed processes, not ones already running.
- **`stop_task {task_id}`** stops one task.
- **`get_task_output {task_id}`** returns `{output, total_bytes, truncated}`: at most the last 8 KiB a shell or Monitor task wrote, with escape sequences, to be shown as plain text. It has no model turn. It works on running or ended tasks of this process. It's refused for agents.
- **`background_tasks_changed`** is a level signal: each frame replaces the whole set. Each entry has `task_id`, `task_type`, `description`, and optionally `subagent_type`, `parent_task_id`, `ambient` and `run_id`. Nothing is sent at startup, so the set resets when the process (re)starts. The manager already resets the count on exit (`server/sessions/manager.ts:533`). Keep that.
- **The `task_*` frames are start/end markers** (`translate.ts:114-117`):
  - `task_started` (start time = the envelope's `at`)
  - `task_progress` and `task_updated` (status)
  - `task_notification`, with status `completed`/`failed`/`stopped`, a `summary`, and `tool_use_id` for agents. Agents link to their `Agent` call through `toolUseId` (FINDINGS #2).
- **Every logged event is wrapped in an envelope with `at`** (`manager.ts:393`). Pages rebuild everything from the log, because the CLI never replays history (FINDINGS #12).
- **The stale chip, likely cause.**
  - The count is `tasks.length` of the last set, ambient tasks included (`manager.ts:574`).
  - The idle check at `manager.ts:283` won't put a session to sleep while `backgroundTasks > 0`.
  - So one ambient watcher keeps the process alive, and the count never resets.
  - This is not confirmed: the user's `~/.sennit` stays untouched.
- `~/.sennit`, `dist/` and port 7373 belong to the user's running Sennit. Verify UI in a headless browser with a scratch `SENNIT_HOME` (jsdom misses layout).

## Approaches considered

1. **The page builds the list from the session's log, and the server sends only the live set (picked).**
   - Same pattern as the subagent list in `timeline.ts`.
   - Finished tasks, summaries, start times and Clear all come from the log, so they survive restarts for free.
   - The server stays the authority on what's alive.
   - Cost: `timeline.ts` grows.
2. **The server keeps a full task list per session and sends it in the summary.**
   - Simpler page.
   - But the server would have to rebuild finished tasks from the log after a restart, duplicating the page's work.
   - Every session in the sidebar would carry its list over the socket.
3. **The tray fetches tasks from a route when opened.**
   - Light on the socket.
   - But the collapsed line needs names and a count at all times, so it ends up polling.

The user picked 1.

## Design

### Protocol and server

- **`translate.ts`.**
  - `background` events keep each entry's `task_type` (as `kind`), `subagent_type`, `parent_task_id` and `ambient`.
  - `task` events keep what they carry, but `kind` becomes optional and is only set when the frame has a `task_type`. Today a `task_notification` without one defaults to `'agent'`, which mislabels ended shells.
  - The page takes a task's kind from its first `background` entry or `task_started`, never from the end event. A task with no kind at all is treated as an agent when it has a `toolUseId` that matches an `Agent` call. *(My call.)*
- **`connection.ts` `initialize`** adds `perTaskStopAffordance: true`.
- **`shared/types.ts`.**
  - The `background` event gets the extra fields.
  - `SessionSummary.backgroundTasks: number` becomes `liveTasks: { id: string; ambient: boolean }[]`: every live task, ambient ones included and marked.
  - This empties on process exit, exactly where the count resets today.
- **Manager.**
  - `s.liveTasks` replaces `s.backgroundTasks`.
  - It's set from each `background` event.
  - It's emptied on exit.
  - The idle check keeps a session awake while `liveTasks` is non-empty, ambient tasks included. That's the same rule as today; now the task is visible and stoppable.
- **Workflow interrupts stop everything** *(my call)*.
  - `perTaskStopAffordance` is per process, so on its own it would also spare background agents when Sennit's workflow machine interrupts a session (`server/workflow/machine.ts` pause, replan, approve, request-changes and the rest).
  - A leftover agent could then edit the shared clone while the next task works there. The code already says "never leave it working while the next task starts in the same clone" (`machine.ts:595`).
  - So the manager gets an `interrupt(s, { stopTasks: true })` path: interrupt, then `stop_task` for each id in `liveTasks`. The workflow runner's `interrupt` effect uses it.
  - The user's Stop button and `POST /api/sessions/:id/interrupt` don't use it.
- **New routes** (match the existing `POST /api/sessions/:id/interrupt` style):
  - `GET /api/sessions/:id/tasks/:taskId/output`
    - Sends `get_task_output` and returns `{output, totalBytes, truncated}`.
    - If no process is running, it answers with a clear "not running" error, and the page shows "Output isn't available after Claude restarted."
  - `POST /api/sessions/:id/tasks/:taskId/stop`
    - Sends `stop_task`.
    - Claude then sends the usual `task_notification` with status `stopped`, so the tray updates from the log like any other end.
- **Clear marker.**
  - `POST /api/sessions/:id/tasks/clear-finished` records a new logged event `{type: 'tasks.cleared'}`.
  - It's recorded through the manager's normal `record`, so it's in the log and pushed to open pages.
  - It isn't sent to Claude.

### Page

- **`timeline.ts`** gets a `listBackgroundTasks(events, liveTasks)`. It returns running tasks and finished tasks.
  - Each has id, kind (shell / monitor / agent / other), description, start `at`, end status, summary, and for agents the `toolUseId`.
  - A task counts as running when its id is in the server's `liveTasks`. That keeps the log honest after a restart: a task with no end event and no live id counts as stopped.
  - Finished tasks recorded before the last `tasks.cleared` are dropped.
  - The tray lists only tasks that went to the background: ids seen in a `background` event, or ended with a `task_notification` after appearing there. Foreground agents that never went to the background stay in the subagent panel only.
  - **Nested tasks are included** *(my call)*. Tasks with a `parent_task_id`, meaning shells, monitors and agents launched by a subagent, appear as ordinary rows, so the count stays honest and each one can be stopped.
    - A nested agent's row opens its nearest top-level agent in the panel, since the panel deliberately leaves out nested agents (`web/src/subagents.ts:4`).
    - A row with `subagent_type: "main-session"`, or with no `Agent` call to link to, has no › link.
    - Stopping a parent doesn't stop its children from Sennit's side. Whatever the CLI does there, the tray reflects it.
  - **Ambient tasks** are returned as their own group and go in the tray's "Watching" line, not "running".
- **The subagent panel** gets the same treatment for its finished agents:
  - a "Finished (N)" fold with Clear;
  - the same `tasks.cleared` marker, so one marker hides finished rows in both places.
  - Running agents are never hidden.
- **The tray component** sits between the timeline and `TurnFooter`/`Composer`, in the same `--column-max` column. It matches `tray-states.html`:
  - **Collapsed:** "▸ ● N running in the background", followed by the task descriptions, cut off to fit.
  - **Open:** running rows first, each with description, kind, elapsed time (`12m 04s`, ticking) and a Stop button. Then "Finished (N)" with Clear, folded.
  - **Output rows, clicked:** any task whose kind isn't agent or workflow (`local_agent`, `local_workflow`) gets an output view *(my call)*. The spike logs only show `local_bash`, and the SDK doesn't name the Monitor types, so this goes by exclusion.
    - The output opens below the row in monospace, about 5 lines, scrolled to the end.
    - It refreshes every 3 s while open and the task runs, and is fetched once more when the task ends.
    - It's plain text, with escape sequences stripped.
    - If Claude refuses the request, the view says "No output for this task."
  - **Watching line:** while ambient tasks are live, a muted "◦ Watching (N)" line sits under the running rows, folded. Opened, each watcher shows the same row as a running task (description, kind, elapsed time, Stop, output). When only watchers are live, the collapsed tray reads "▸ Watching (N)" in muted text, not "N running".
  - **Agent row (›):** selects that agent in the subagent panel when wide. On a narrow window it scrolls to the agent's row in the chat.
  - **Nothing running, some finished:** a muted "▸ Nothing running · N finished · Clear" line.
  - **Nothing at all:** no tray.
  - **Stop:** one click, no confirm. The row shows "stopping…" until the end event arrives.
  - The tray starts collapsed. Open or closed is remembered per session.
- **The header chip** for background tasks is removed (`Conversation.tsx:173`).

### Tests and checks

- Unit tests:
  - translation of the new fields;
  - ambient tasks kept in `liveTasks`, marked, and still blocking sleep;
  - the workflow interrupt stopping every live task, while the user's Stop doesn't;
  - kind taken from the start event, not the notification;
  - nested tasks and their › destination;
  - routes (output, stop, clear);
  - `listBackgroundTasks` (running, finished, cleared, restart with no live ids);
  - tray rendering states.
- A browser check with a scratch `SENNIT_HOME`, a real session and a real background shell:
  - the output shows;
  - Stop ends the task;
  - pressing Stop on the turn leaves a background agent and a background shell running;
  - Clear survives a reload;
  - a Monitor shows up in the right place, running or Watching.

## Left to the builder

- Naming and file layout of the tray component and route handlers.
- How to strip escape sequences (a small regex is fine).
- Whether the elapsed-time tick shares a timer with anything existing.
- How the "other" task kinds (for example `local_workflow`) are labelled: use the raw kind as the label.
