# Gates

A gate is a setting a person makes about something Sennit would otherwise do on its own or let an agent do, and Sennit's code enforces it. This area covers the two kinds of gate (tool gates and workflow gates), how tool gate rules are written and combined, and the options each gate offers. How a gate's question reaches the person belongs to sessions and interface, and the hook that carries tool gates belongs to agent connection.

## The idea

**Gate**: A per-person setting that governs one automatic action or checkpoint and is enforced by Sennit's code, never by an agent's instructions. Each gate has its own set of options; for an automatic action they are auto, ask or off, and for a checkpoint they name who reviews.
_Avoid_: policy, guardrail, checkpoint, toggle

**Tool gate**: A gate on the tool calls a session's agent makes, written as a list of rules and answered every time a call is about to run.
_Avoid_: permission, tool permission, PreToolUse gate

**Workflow gate**: A gate at a point where Sennit's own runner pauses between sessions of a feature, such as before tasks start or after one is done. It is not tied to a tool call.
_Avoid_: review setting, checkpoint

## Tool gate rules

**Gate rule**: One line of a tool gate: which tool, optionally which command, and what to do about it.
_Avoid_: gate, permission rule

**Gate action**: What a rule does with a matching call. Allow means Sennit has no opinion and stays out of the way, ask holds the call until a person answers, and block refuses it with a message the agent sees.
_Avoid_: verdict, decision

**Gate ask**: A tool call held because a rule says ask, waiting for the person to allow or deny it once.
_Avoid_: gate card, approval

**Pattern**: The command a shell rule looks for, written as words such as `git push`, matched against each program and its arguments whatever options sit between.
_Avoid_: regex, filter, command prefix

**Tool group**: A name that stands for several tools in one rule: the shell group covers every tool that runs shell commands, and the files group covers the tools that edit files.
_Avoid_: category, tool set

**Personal gate**: A rule in the person's own list, which applies in every project.
_Avoid_: global gate, user gate

**Project override**: A rule kept for one project. It replaces the personal rule with the same tool and pattern in that project, and otherwise adds to the personal rules.
_Avoid_: project gate, project minimum, local rule

**Strictest wins**: How several matching rules combine: block beats ask, and ask beats allow.
_Avoid_: priority, precedence

**Unclear command**: A shell command Sennit cannot read with confidence, such as one that builds its text at run time. Any ask or block rule whose program might be involved applies to it as ask.
_Avoid_: opaque command, unparseable command

**Built-in rule**: A rule Sennit applies to workflow sessions itself, which the person does not list or edit: no skills in workflow sessions, and no file changes for read-only roles.
_Avoid_: system rule, hidden rule

## Workflow gates

**Plan review**: The workflow gate after planning. Ask holds the task list for the person to review and edit before anything runs, and auto goes straight on.
_Avoid_: plan approval

**Task review**: The workflow gate after each task's work. Its options are off, agent, human, or agent then human, which says who must approve the work before the next task.
_Avoid_: per-commit review, ticket review, code review

**Push back**: The workflow gate for sending a feature's approved work from its own clone back to the person's own checkout. Its options are auto, ask or off.
_Avoid_: push, merge back

**Dependency start**: The workflow gate for starting a task that was waiting on another feature once that feature's work is done. Its options are auto or ask.
_Avoid_: unblock

**Absorb changes**: The workflow gate for applying the small changes an assessor decides a feature can take on its own. Its options are auto or ask; what needs the person always comes to them.
_Avoid_: auto-apply

**Task requests**: The workflow gate for adding a task that another feature asked for. Its options are auto or ask; auto accepts only what the assessor sized as small and in scope.
_Avoid_: task asks, cross-feature requests
