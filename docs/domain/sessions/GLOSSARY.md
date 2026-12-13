# Sessions

A session is one conversation with Claude Code that Sennit keeps, from creation until deletion, whether or not a Claude process is running for it. This area covers its states, sleep and resume, what a crash leaves behind, stopping, the decision inbox, notices, background tasks and subagents; how the inbox is drawn belongs to the interface, how Sennit talks to Claude Code to agent-connection, and gating to gates.

## The session

**Session**: One conversation Sennit keeps for a project, with its own title, working folder, model and permission mode. It outlives any Claude process: the same session can be asleep, woken and asleep again.
_Avoid_: stream, chat, agent

**Event log**: Sennit's own record of everything that happened in a session, as normalized events. The conversation is always read from it, because Claude Code replays no history when a session resumes.
_Avoid_: transcript, history, session file

**Wake**: Starting a new Claude process for an asleep session so that it picks up where it left off, using its Claude session id. It happens on the next message.
_Avoid_: resume, restart, reconnect

**Sleep**: Ending the Claude process of a session that has been idle with nothing pending, to save memory. The session and its log stay; the next message wakes it.
_Avoid_: suspend, hibernate, close

## States

**Status dot**: The one indicator of a session's state, always following Claude's own state events and never "did we just send something".
_Avoid_: status light, badge

**Starting**: The state of a session whose Claude process is launching. Messages typed now wait until Claude is ready.
_Avoid_: launching, booting

**Working**: The state of a session in which Claude is running a turn.
_Avoid_: running, busy

**Needs you**: The state of a session that has at least one open decision. The same words also name the region on screen (see Needs you (region) in interface) and a task state (see Needs you (task) in workflow).
_Avoid_: blocked, waiting

**Done (unread)**: The state of a session whose turn finished since the person last viewed it. It is kept across sleep and restart, and it outranks asleep because it is the only signal that a turn finished.
_Avoid_: unread, finished, notification

**Idle**: The state of a live session with nothing happening and nothing unread.
_Avoid_: ready

**Asleep**: The state of a session with no Claude process: its history is on disk and the next message wakes it. Every session is asleep after Sennit starts.
_Avoid_: stopped, offline, dormant

**Error state**: The state of a session whose process exited unexpectedly or whose start-up was refused.
_Avoid_: crashed, failed

## Leaving and returning

**Interrupted when Sennit stopped**: The mark on a session that was mid-turn when Sennit shut down or crashed. Its open decisions were withdrawn and its waiting messages cancelled.
_Avoid_: crashed, lost

**Crash repair**: Writing into a session's log, when Sennit next starts, what a clean exit would have written if Sennit died without writing it.
_Avoid_: recovery, restore

**Queued message**: A message the person sent that Claude has not started yet. It shows as queued until it starts, and is cancelled, never sent later, if the session ends first. How it is folded in is its send mode (see agent-connection).
_Avoid_: pending message, draft

**Stop**: The person's action that ends the running turn and nothing else. It is an interrupt (see agent-connection) that leaves background tasks running.
_Avoid_: cancel, kill, abort

## The inbox

**Inbox**: The list of every open decision from every session, oldest first, shown in the Needs you region. A decision is in it only while it waits for an answer; a finished turn is the done (unread) dot, not an inbox item. The region also holds cards for features waiting on the person; those are not decisions and not part of this list (see Feature card in interface). See Decision in agent-connection.
_Avoid_: queue, notifications, to-do list

**Withdrawn decision**: A decision Claude no longer waits on, because of an interrupt, a message sent with mode `now`, or the session ending. It leaves the inbox without an answer.
_Avoid_: expired, cancelled, timed out

## Notices

**Notice**: A message from Claude Code about itself (such as an update, a plugin problem or compacting) that Sennit shows as a banner in the session where it arrived. It carries a level.
_Avoid_: alert, warning, toast

**Health strip**: Sennit's own line of start-up checks (Claude found and its version, the logged-in account, the store writable), for problems that are Sennit's, not a session's.
_Avoid_: status bar, diagnostics

## Background work

**Background task**: Work a session left running beyond its turn: a shell command, a monitor, an agent or a workflow. It can start a turn on its own when it finishes.
_Avoid_: job, daemon, background process

**Live task**: A background task Claude Code reports as still running, by task id. The set resets when the Claude process starts or exits.
_Avoid_: running task

**Ambient task**: A live task Claude flags as a live-update watcher, requested or auto-started. It is counted apart from the other live tasks, shown as "Watching", and still keeps the session awake.
_Avoid_: watcher, hidden task

**Finished task**: A background task that has ended as `completed`, `failed` or `stopped`, with Claude's one-line summary. It stays listed until the person clears it.
_Avoid_: dead task, old task

**Clear marker**: The `tasks.cleared` entry Sennit writes in a session's log to hide the finished tasks and agents before it. It never hides a live one and is not sent to Claude.
_Avoid_: reset, delete

## Subagents

**Subagent**: An agent a session's Claude starts through an `Agent` call (formerly `Task`), whose own calls, thoughts and replies nest under that call. A subagent can start subagents of its own.
_Avoid_: child agent, worker, sub-session

**Subagent status**: One of `running`, `done`, `failed` or `stopped`. Task events decide it over the tool result, and an agent with neither a result nor a final task status counts as stopped once its turn or the session ends.
_Avoid_: agent state
