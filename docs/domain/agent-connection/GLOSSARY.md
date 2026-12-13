# Agent connection

How Sennit talks to Claude Code: each agent is a headless Claude Code process driven over its input and output, and everything Claude-specific sits in one layer that turns Claude's messages into Sennit's own events. Session lifecycle, the inbox and gate rules belong to other areas; this area stops at what the connection sees and does.

## The layer

**Agent connection**: The one layer of Sennit that knows anything Claude-specific: launching Claude Code, speaking its protocol, turning what it sends into normalized events and carrying answers back. Its interface is written so another harness could implement it later.
_Avoid_: harness layer, Claude layer, wrapper

**Claude adapter**: The Claude Code implementation of the agent connection, and the only one today.
_Avoid_: Claude driver

**Connection**: One live link from Sennit to one running Claude Code process, through which a session sends messages, interrupts, answers decisions and stops, and from which its normalized events arrive.
_Avoid_: client, channel

**Headless session**: Claude Code run without a terminal, as a process whose input and output Sennit drives directly, on the person's own Claude login.
_Avoid_: terminal session, background agent, agent view

## The wire

**Stream-json**: The line-by-line JSON format Claude Code reads on its input and writes on its output in headless mode.
_Avoid_: JSON mode

**Control protocol**: The requests and replies Claude Code and its host exchange over stream-json, beyond plain messages: initializing, interrupting, asking permission, answering. It is Claude Code's internal wire format, not a documented public interface.
_Avoid_: SDK protocol, API

**Agent SDK type definitions**: The type definitions shipped with Anthropic's Agent SDK package, read as the reference for the control protocol. Sennit reads them and does not depend on the SDK library.
_Avoid_: the SDK, SDK library

## What comes out

**Normalized event**: One of Sennit's own event kinds (text, thinking, tool call, tool result, task, decision opened or closed, notice, turn done, session exited, and so on) that Claude's messages are translated into. The interface, the log and everything above the agent connection see only these.
_Avoid_: frame, Claude event, message

**Decision**: A request from Claude that waits for a person's answer: a permission prompt, a gate ask, a question or a plan to approve. Its kind is `permission`, `gate`, `question`, `plan` or `other`.
_Avoid_: prompt, approval, card

## What goes in

**Send mode**: How a message sent while a turn is running is treated: `next` folds it in at the next tool boundary, `later` queues it as its own turn, and `now` stops the running tool first and then runs it as the next turn.
_Avoid_: priority, queue mode

**Interrupt**: A request that ends the running turn: a tool in flight is rejected, the turn ends in error, and the same process takes the next message.
_Avoid_: cancel, abort, kill

**Permission mode**: One of Claude Code's permission settings that a session starts under: `default`, `acceptEdits`, `plan`, `auto` or `dontAsk`. Bypassing permissions is not offered.
_Avoid_: approval mode, autonomy level

**Gate hook**: The callback Sennit registers with Claude Code at start-up so that Claude asks Sennit before every tool call, and before the shell commands a skill's text runs, even calls the person's own settings allow.
_Avoid_: PreToolUse gate, hook

## Starting and stopping

**Claude binary**: The Claude Code program Sennit runs, found on the search path for the operating system or at a path set in Settings, and run directly, never through a shell.
_Avoid_: claude command, CLI path

**Claude session id**: The identifier Claude Code gives its own session, used to resume it in a new process. It is not the id of a Sennit session.
_Avoid_: session id, resume id

**Claude info**: What Claude Code reports about itself when started: its version, the logged-in account and the models with their effort levels.
_Avoid_: Claude details, CLI info

**Minimum supported version**: The oldest Claude Code version Sennit runs. Below it, Sennit refuses to start sessions and says why.
_Avoid_: required version, MIN_CLI_VERSION

**Tested version**: The newest Claude Code version Sennit was checked against. Newer versions run normally, with a quiet note in Settings.
_Avoid_: latest version, supported version

**Startup refusal**: Sennit declining to run a session because Claude Code cannot guarantee the gate hook blocks on failure, is older than the minimum supported version, or exited during start-up.
_Avoid_: launch failure, init error

**Pass-through list**: The Claude Code environment settings that people set on purpose (provider, login token, shell, output limits) and that therefore reach every session. Other settings Claude Code sets for its own session are dropped.
_Avoid_: env allowlist, whitelist

**Process tree**: Claude Code and everything it started, ended together when a session stops.
_Avoid_: child processes, process group

**Job object**: The Windows mechanism Sennit uses so that closing one handle ends a whole process tree, including processes whose parent has already gone.
_Avoid_: kill-on-close job, taskkill
