# Workflow

This model is due to be remodelled from the ground up (issue #33, decided by the user on 2026-12-12): the terms below describe the code as it is today, not a settled design, and they may change. The workflow is how Sennit takes a feature from a conversation about requirements to approved commits on a branch, by running fresh agent sessions itself, with every automatic step behind a gate.

## Work

**Feature**: A piece of work in a project that goes through the workflow, from requirements to a branch of approved work. Several features can be live at once, in one project or several.
_Avoid_: stream, workstream, ticket

**Task**: One step of a feature's plan, kept as data by Sennit: what is true now, what should be true, how to tell it is done, and what it depends on. It is not a ticket in a tracker or a Background task in sessions, and only Sennit sets its status.
_Avoid_: ticket, story, work item

**Stage**: Where a feature is in its life: requirements, planning, plan review, preparing, running or done. The code calls it a phase (`FeaturePhase`); the user chose Stage on 2026-12-12, and it may change with the remodel (issue #33).
_Avoid_: phase, step

**Spec**: The written statement of what a feature should build, agreed in the requirements conversation and saved in Sennit's store. It can be replaced by a newer version.
_Avoid_: requirements doc, design

**Plan**: The list of a feature's tasks, in the order they run.
_Avoid_: task list, backlog

**Workflow session**: A session Sennit starts itself for one role of a feature (a requirements chat, a planner, an implementer and so on), tagged with its feature and task. Sessions are fresh for each role and each round.
_Avoid_: stream session, agent run

**Role**: The part a workflow session plays: requirements, planning, implementer, fixer, reviewer or assessor. Each role has its own brief and only the tools of its role.
_Avoid_: agent type, persona

**Brief**: The instructions Sennit gives a workflow session for its role, in a file Sennit ships and adapts from superpowers. It is Sennit's own text and does not change when a person updates superpowers.
_Avoid_: system prompt, skill

**Sennit tool**: A tool Sennit hosts for a workflow session so the agent can hand its work back, such as saving the spec, saving the tasks, finishing a task or reporting a review. No Sennit tool sets a task's status.
_Avoid_: MCP tool, workflow tool

**Runner**: The part of Sennit's code that runs features: it reacts to session events and the person's actions, and decides what happens next. There is no long-running lead agent.
_Avoid_: lead, director, orchestrator

## The run

**Task status**: Where a task stands: waiting, implementing, agent review, fixing, your review, approved, skipped, needs you or blocked. Only Sennit writes it, from what it observes.
_Avoid_: ticket state

**Needs you (task)**: The state of a feature or task that cannot go on without the person, with a reason and usually a Retry; it is not the session state of the same name (see Needs you in sessions) nor the region on screen (see Needs you (region) in interface). The reasons include a reached review limit, nothing committed, a failed or stopped session, a failed setup, a lost dependency and a merge conflict.
_Avoid_: stuck, failed, blocked

**Blocked**: A task that waits because a task in another feature it depends on is not approved yet. It is not an error, and the feature waits there instead of running later tasks.
_Avoid_: stuck, needs you

**Agent review**: A fresh reviewer session that looks at a task's change and reports it clean or lists issues, each important or minor. Important issues go to a fixer; minor ones are recorded and count as clean.
_Avoid_: code review, AI review

**Human review**: The person's review of a task's change, shown as a read-only diff, ending in approve or request changes with a note.
_Avoid_: manual review

**Fixer**: A fresh session that answers an agent review's issues, with the same brief as an implementer.
_Avoid_: repair agent

**Task's change**: What one task added: the difference between the commit when the task started and the commit when it was approved. Reviewers and the diff view show it.
_Avoid_: diff, patch

**Pass and round**: A pass is one trip through the configured reviews, starting again after the person requests changes; a round is one agent review within a pass.
_Avoid_: iteration, attempt

**Parked task**: A task whose implementer finished for now because it is waiting on a task it requested from another feature, so review runs once after the resumed work.
_Avoid_: paused task

## Clones

**Clone**: The full git clone of a project that Sennit makes for a feature, where all of that feature's work happens on its own branch. The person's own checkout is never changed, except by Sennit pushing that branch into it.
_Avoid_: worktree, workspace, sandbox

**Push target**: The commit that should be in the person's checkout when Sennit pushes back (see Push back in the gates glossary): the end of the most recently approved task, or the clone's latest commit once the feature is done. Unreviewed commits are never part of it.
_Avoid_: branch tip, head

**Include file**: A file in a project that lists the ignored files, such as environment files, to copy into each clone. Files matched one by one are read-only in the clone.
_Avoid_: worktree include

**Setup command**: A per-project command Sennit runs once in a new clone, such as an install, before tasks start.
_Avoid_: bootstrap, install step

## Connected features

**Cross-feature dependency**: A task's need for a task in another feature, in the same project or another. The task waits until that other task is approved.
_Avoid_: link, blocker

**Linked work**: Another feature's approved work made available in a dependent feature's clone, so builds and tests see it. Within one repo it is merged in (stacking); across repos it is a read-only snapshot that the agent connects through files git does not track.
_Avoid_: upstream copy, vendored work

**Snapshot**: A read-only checkout of another feature's approved work at one commit, shared by every feature that needs that commit.
_Avoid_: copy, mirror

**Landing note**: A line the person needs to know to land a feature with the others, such as which feature it builds on or which work is not yet released. Sennit shows them and never acts on them.
_Avoid_: merge note, release note

**Message**: What one feature tells others, kept by Sennit and sent on by its own rules: an approved task, a changed plan, an announcement, a task request or an overlap warning. Agents add some messages but never choose who receives them; it is not the Queued message in sessions.
_Avoid_: notification, event

**Overlap**: A warning that approved work touched files another live feature in the same repo plans to change or has changed. It merges nothing and blocks nothing.
_Avoid_: conflict, clash

**Assessor**: A short, read-only session that sorts the messages a feature received into small calls to absorb and matters to escalate to the person. When unsure, it escalates.
_Avoid_: triager, router

**Call made**: A small change the assessor handled on a feature's behalf, recorded on the task it changed so the person can see what was decided for them.
_Avoid_: auto-fix, absorbed change

**Task request**: A request from one feature's agent for a task to be added to another feature, because its own task needs something that feature never planned. The task joins only through a gate.
_Avoid_: task ask, cross-feature ticket
