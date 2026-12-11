# Connected workstreams: features that wait on, warn and ask each other (design)

Project 3 of 3 on the way to parallel workstreams (1: the SQLite store, done; 2: a clone per feature, done). Builds on `2026-12-08-sennit-part2-workflow-slice-design.md` (features, tasks, the runner, gates) and `2026-12-08-clone-per-feature-design.md` (clones, push back). Read both first.

Status: brainstormed with the user on 2026-12-10.

## Intent

Sennit's payoff is many workstreams running at once, fast, and landing together (the user, 2026-12-10). A workstream is a **feature**. People run several at once in three shapes:

1. **An epic.** One person takes a Jira epic with several stories, each a feature, that come together as one cohesive change.
2. **Unrelated small features** at once, in one project or several.
3. **Connected projects at once.** The user's real case: DAWGS (a Go library), BloodHound CE (depends on DAWGS as a tagged Go module, `github.com/specterops/dawgs v1.0.3`) and BloodHound Enterprise (depends on DAWGS directly and pulls in BHCE as a git submodule). Connected projects form a web, not a chain, and the link can be a package dependency, a submodule, or nothing formal. Native harnesses don't offer working across projects at once; Sennit already does, and the user counts it a big win.

How a person works across DAWGS, BHCE and BHE by hand today: DAWGS first, since it's the common dependency; then BHCE and BHE side by side where possible, in order when a BHE change needs a BHCE one; a local link (Go's `replace`, or a submodule pointed at a work-in-progress commit) while developing, never committed.

What Sennit adds: start the DAWGS feature running, then open BHCE and go through requirements and planning while DAWGS runs. From the conversation, the agent works out that BHCE needs DAWGS's work and records the dependency. BHCE's run waits until that work is approved, then **starts on its own**, so the person moves on to a third feature instead of babysitting the second. If something changes in DAWGS that affects BHCE, agents absorb small things themselves and bring the rest to the person.

**Why now:** what sold the user on parallel workstreams was the communication between them (roadmap, 2026-12-08).

## Goals

- A task can depend on a task in **another feature**, in the same project or another one. It waits until that task is approved, then runs. When a run starts, its tasks that depend on nothing outstanding run straight away.
- When a dependency is met, Sennit wires the upstream feature's approved work into the waiting feature's clone, so builds and tests see it, and makes sure the wiring is never committed.
- Features hear about changes that affect them: plan edits, approved work, announcements from agents. An agent sorts each one by cost and risk: absorb it and record "a call I made", or escalate to the person with its reasoning.
- An agent that finds it needs something another feature never planned **requests a task** on that feature, and its own task waits for it.
- Likely merge conflicts between features in the same repo are flagged before they happen: at planning time from overlapping plans, and while running from approved diffs.
- The person can see at a glance what each feature waits on, what waits on it, and the calls agents made on their behalf.
- Every automatic step is a gate the person sets (shared, gated automation: auto / ask / off, per person, per project override).

## Non-goals

- **Lanes**: a feature's running phase splitting into parallel streams. Designed for (below), not built. The planner breaking out tasks is where lanes will come from, and they use the same task-level `dependsOn`.
- Landing: PR review, merging, releasing or tagging a library, bumping a dependency version. Users manage those (the user: "we already deal with things getting stuck in PR review hell and branches are long lived").
- Automatic rebasing or merging between unrelated clones. The one merge Sennit makes is stacking a same-repo dependency (below), which the person asked for by depending on it.
- An explicit "epic" or group object. Features become connected through their dependencies and overlapping files. A grouped view can come later as UI.
- Declaring projects as connected in settings. The agent infers connections and the person confirms them through the dependency it proposes.
- Agents querying `sennit.db` directly (the roadmap's open question; settled below).

## Anti-goals

- One feature quietly rewriting another's plan. A requested task joins another feature only through a gate (ask by default).
- A local link (a path into Sennit's folders, a `replace` line pointing at a snapshot) ending up in a commit that reaches the person's checkout without them being told.
- Agents choosing who hears what. Sennit routes every message from facts it holds.
- Anything that matters enforced only by prompt instructions (overview anti-goal). Waiting, routing, gates and the link check are Sennit's code.
- Token spend that runs away: an assessment per message, re-assessing the same thing, assessors starting each other in a loop.

## Approaches

How a message gets from one feature to another, and who acts on it:

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Sennit as the post office, plus a short assessor session.** Messages live in a table in `sennit.db`. Agents add them through Sennit tools; Sennit adds its own from facts it sees (a task approved with its diff, a plan edited). Sennit routes each from dependencies and overlapping files. A message reaches a feature in the first message of its next session; when it needs a decision sooner, Sennit runs a short read-only assessor that absorbs or escalates. | Fits what exists: tools validated on arrival, status written only by Sennit, every automatic step gated, fresh sessions per role. Costs tokens per assessment, so messages are batched. |
| B | Agents check a shared inbox: every session gets a "read messages" tool and is told to check it. | Less machinery, but depends on agents remembering to look (a prompt-only rule), and a waiting or finished feature has no session to check anything. |
| C | Agents query the database directly, read-only. | Flexible, but agents depend on Sennit's internal tables, see more than their role needs, and Sennit can't tell what anyone read. |

The user chose **A** (2026-12-10).

## Design

### Cross-feature dependencies

- A task's `dependsOn` entries may name a task in another feature. Today they're task ids within the feature; they become references that can carry a feature: a bare id means this feature (unchanged, so existing data reads as before), and a qualified one names `<featureId>/<taskId>` (the builder picks the stored shape). Lanes later use the same references.
- **Who adds them:** the planner, through `save_tasks`, after reading other live features (below). The person can add or remove them when editing tasks, like any field.
- **What can be depended on** (my call, after the builder check): a task in a feature whose plan is saved (plan review, running, or done). A feature still in requirements or planning can't be pointed at; the planner can request a task from it instead, or the person adds the dependency later.
- **Stable task ids** (my call, after the builder check). Today `save_tasks` numbers tasks `t1..tN` by position on every save, so a re-plan would silently re-point a reference. Task ids become unique and stable (a re-plan gives new tasks new ids). When a re-plan or an edit would remove a task another feature depends on, Sennit asks first ("BHCE task 2 depends on this task"), as it already asks before replacing hand-edited tasks. If the person goes ahead, the dependents get `dependency_lost`.
- **Validation** on `save_tasks` and on edits, with errors back to Claude as today: the feature and task exist and the feature isn't deleted; no cycle across **all** features; a feature can't depend on a task of its own that comes later in order (unchanged rule).
- **Run order counts as a dependency** (my call, after the builder check). While tasks run one at a time, each task in effect waits on the one before it. So the whole-graph check includes those order edges: A.t1 needing B.t2 while B.t1 needs A.t2 is a deadlock even with no direct cycle, and is refused. When lanes arrive, order edges give way to real `dependsOn` within a lane.
- **Met** means the upstream task is `approved`. Skipped doesn't count (my call: a skipped task's work may not exist). A met dependency stays met even if the upstream feature later goes on (more tasks, a requested task); a change to already approved work reaches the dependent as a message instead.
- **The runner.** Tasks still run one at a time in order (lanes are later). When the next waiting task has an unmet cross-feature dependency, the feature **waits there**: no session runs, and the task shows a new status, `blocked`, with what it's waiting on ("waiting on DAWGS · task 3: add the query option"). It doesn't skip ahead to later tasks (my call: running out of order is the lanes' job). When the last unmet dependency is approved, the `dependencyStart` gate decides: `auto` (default) starts the task; `ask` puts a card in the inbox ("DAWGS task 3 is approved. Start BHCE task 2?").
- **Starting the run** (the Start button after plan review) is allowed while dependencies are unmet. Tasks before the first blocked one run at once. This is the main way a person gets "fast": plan the next feature while the first runs, press Start, move on.
- **Upstream trouble:**
  - The upstream task goes to needs you, or its feature is paused: the dependent keeps waiting, and its line says so ("waiting on DAWGS · task 3, which needs you").
  - The upstream task is skipped, or its feature is deleted: the dependent task goes to **needs you** with a new reason, `dependency_lost`, naming what happened. Its options are the usual ones plus **Remove dependency** (run without it).
- **On restart** features come back paused as today. On resume, dependencies are re-checked; any met while Sennit was down follow the `dependencyStart` gate.

### Wiring upstream work into a clone

When a task's cross-feature dependencies are met and the upstream feature is in a **different repo**:

- **Snapshots.** Sennit makes a read-only snapshot of the upstream feature's approved work: a checkout of the upstream clone at the commit that satisfies the dependency (the upstream feature's push target at that moment, which contains the depended-on task's `endCommit`). Snapshots live under `~/.sennit/snapshots/<feature-id>/<short-commit>/` and are shared by every dependent wanting that commit (my call). Files are made read-only, like the include files in clones.
- **The snapshot only moves between sessions** (my call). A dependent session never sees upstream code change under it mid-turn. When a later task needs later upstream work, the next task's session gets a newer snapshot.
- **The link is the agent's job; checking it is Sennit's.** Linking is ecosystem-specific, so Sennit doesn't try to do it generically. The implementer's first message gets a **Linked work** section: which upstream feature, the snapshot's path and commit, what the dependency was, and the rules below. (My call: auto-writing the link for known ecosystems is a later step, if agents get it wrong.)
- **Links live in untracked files only** (my call, after the builder check). Today a task can't finish with a dirty working tree (`git status --porcelain` must be empty), and a link in a tracked file (a `replace` line in `go.mod`) would trip that on every task. So the rule is: link only through files git doesn't track, which every common ecosystem supports: Go's `go.work`, Cargo's `[patch]` in `.cargo/config.toml`, `npm link` / `pip install -e` (they write into ignored folders). The agent registers each such file with a new tool, `register_link(paths)`; Sennit adds them to the clone's own `.git/info/exclude` (local to the clone, never pushed), so the clean-tree check passes and the link stays in the clone across sessions (reviewer, fixer, later tasks). When the snapshot moves, the next session's **Linked work** section names the new path and tells the agent to update its registered link files. A tracked file edited only to link (the agent can't find an untracked way) is an escalation to the person, not a workaround.
- **The link check** (enforced by code): when a task finishes, Sennit searches the task's commits for any path under `~/.sennit/` (the snapshot path, the clone paths, written in either slash style). A hit is treated like "nothing committed" today: one follow-up message in the same session ("your commit contains a local link to …; take it out of the commit"), then needs you with a new reason, `local_link_committed`. Agents can't hide a local link to a snapshot without dropping the path itself, which also stops it working.
- **Submodules** (BHE pulls in BHCE this way). The clone design left them alone; here they matter. When the upstream feature's repo is a submodule of the dependent's repo, the agent checks the submodule out at the snapshot's commit. Committing a submodule pointer to that commit is legitimate final work, but the commit exists only in Sennit's clone and the person's checkout, not on the shared remote, so Sennit records it as a **landing note** (below) rather than refusing it.
- **Same repo: stack it, like stacked PRs** (the user, 2026-12-10, after the builder check). When a task's dependency on another feature in the same repo is met, Sennit fetches the upstream feature's approved commit (its push target, from the upstream clone) into the dependent's clone and merges it into the dependent's branch before the task's session starts. The dependent then builds and tests against the real code. The merge is Sennit's step, between sessions, never an agent's; it never rewrites history (a plain merge, no rebase, no force). A later dependency on newer upstream work merges again the same way. If the merge conflicts, Sennit aborts it, leaving the clone as it was, and the task goes to needs you with a new reason, `stack_conflict`, naming the files; the person can resolve it in the clone by hand and Retry, or Remove dependency. The dependent's branch now carries the upstream's commits, so its landing notes say "contains `sennit/<upstream>`; land after it". This is a deliberate build-on, unlike conflict warnings between unrelated features, which never merge anything. The task's diff for review stays `startCommit..endCommit` with `startCommit` taken after the merge, so reviewers see only the task's own change (my call).

### Landing notes

Each feature collects what the person needs to know to land it with the rest, in order: which features it depends on, which upstream work isn't released yet (for example "uses DAWGS work on `sennit/query-option`, not in a tagged release"), and any submodule pointer committed to a commit that isn't on a shared remote. Shown on the feature panel and in the done message. Sennit doesn't act on them; they are the "land together" checklist.

### The message stream

A new table in `sennit.db` holds every cross-feature message. A message has: who sent it (a feature, plus a lane once lanes exist, so lanes slot in without a redesign), the features it's for, its kind, its content, and when each recipient got it and how it was dealt with. The builder designs the schema, with a migration as usual.

**Kinds and where they come from:**

| Kind | Written by | Content |
|---|---|---|
| `approved` | Sennit, when a task is approved | the task, its summary, the files its diff changed |
| `plan_changed` | Sennit, when a feature's tasks change after its run started, or a new spec version is saved while others depend on it | what changed (added, removed, edited tasks) |
| `announce` | an implementer, through a tool | a change others may care about that isn't obvious from files ("renamed `Query.Run` to `Query.Execute`") |
| `task_request` | an implementer, fixer or assessor, through a tool | a proposed task for another feature (below) |
| `overlap` | Sennit, from approved diffs | files this feature changed that another feature plans to change or has changed |

**Routing** (Sennit's code; agents never pick recipients): a message goes to features that depend on the sender (for `approved`, `plan_changed`, `announce`), the feature named in a request, and live features in the **same repo** whose planned `areas` or changed files overlap the sender's changed files (for `approved` and `overlap`). "Live" means not deleted and not done; a done feature still receives a `task_request`. "Same repo" is the same git root, or clones of the same remote URL (my call). How loosely `areas` text matches file paths is the builder's call; it's free text, so matching only narrows who hears; the agent judges whether it matters.

**Delivery:**

- **Into the next session.** Undelivered messages for a feature go into the first message of its next workflow session (planner, implementer, fixer), as a **From other features** section, just as earlier tasks' summaries go in today. Reviewers get only what bears on the diff they review (my call).
- **Before running** (requirements, planning, plan review): messages wait for the next planning session or the run start. If the feature is at plan review, the panel shows them next to the task list so the person can re-plan if needed. No assessor (my call).
- **A decision needed sooner: the assessor.** Sennit starts an assessor when a feature that is running, paused or waiting receives a message of kind `plan_changed`, `announce` or `overlap` that touches a task not yet approved, or a `task_request` (on any feature that isn't deleted). Its job is to sort, not to code.
- **Into a live session.** If the assessor decides the task running right now is affected, Sennit sends the message to that session at the end of its current turn, as a queued message (the composer's queue already exists). It never interrupts a turn (my call).

### The assessor

A new workflow role and session kind. Read-only, like the planner and reviewer: the `files` group is blocked, and the `Skill` tool is blocked as for every workflow session. It runs in the feature's clone (or the project folder, if no clone exists yet), with:

- the feature's spec and task list (with statuses and summaries);
- the batch of messages;
- the sender feature's relevant tasks, and diffs where the message is about approved work.

It ends with `report_assessment`:

- **`absorbed`**: a list of **calls made** (each one line: what changed and why it's low-cost), plus any edits to this feature's waiting tasks (same shape as the person's task edits; only `waiting` or `blocked` tasks; validated as edits are today).
- **`escalate`**: its reasoning, what it thinks should happen, and any proposed task edits for the person to accept.
- For a `task_request`, it also says how big the request is for this feature: **in scope and small**, or **changes the plan** (below).

**The sorting rule** (the user's): the same reasoning a planner uses when it reports "calls I made on my own" (low cost, doesn't change what gets built) versus "things you should look at" (changes what gets built, or uncertain). The assessor's brief spells this out with examples and says: when unsure, escalate.

**Gate: `absorbChanges`.** `auto` (default): absorbed results apply at once (task edits saved, calls recorded); escalations come to the person. `ask`: every assessment, absorbed or not, comes to the person as a card with the proposed edits, to accept or dismiss.

**Cost limits** (my calls):
- Messages are batched: an assessor starts after a short quiet period (builder picks, for example 30 seconds) and takes everything that has arrived by then. At most one assessor per feature runs at a time; messages arriving meanwhile go into the next batch.
- An assessor's own task edits produce a `plan_changed` message, which can start an assessor on features that depend on it. A chain is allowed; a cycle isn't. Sennit never starts an assessor on a feature because of a message that a change from that same feature caused within the same chain (the builder tracks a chain id on messages).
- A failed assessor (crash, ends without the tool) puts a needs-you on the feature with the usual Retry, as for other roles. The feature's own run carries on meanwhile, except a blocked task stays blocked.

### Requesting a task from another feature

An implementer or fixer that finds it needs something another feature never planned calls `request_task` with: the target feature, a proposed task (title, now, want, done when, test first, areas), and why it's needed. Then:

1. The requesting task gets a dependency on the proposed task, so it **waits** once it ends its turn. The implementer is told, in the tool result, to commit what it has and call `finish_task` with a summary saying it's waiting. It doesn't wait in a live session. (Builder: this needs a status or flag meaning "finished for now, resumes when the dependency is met", so review doesn't treat partial work as done; the task's review runs once, after the resumed work.)
2. The target feature gets a `task_request` message, and an assessor sizes it. Then the **`taskRequests`** gate on the target: `ask` (default) puts a card in the inbox: who asked, why, the proposed task, and the assessor's sizing ("small and in scope" or "changes DAWGS's plan: …"), with **Accept**, **Edit and accept** and **Decline (with a note)**. `auto` accepts requests the assessor sized as small and in scope, and asks about the rest.
3. **Accepted:** the task is added to the target as `waiting`, after its last task in order (my call; the person can reorder). If that position would deadlock (an earlier task in the target waits, directly or not, on the requesting feature), Sennit places it just before the first such task instead, and the card says where it will go and why (my call, after the builder check). A requested task has no dependencies of its own, so such a place always exists; an edit that adds some is checked like any other. A **done** feature reopens: phase goes back to `running` with the new task, its clone and branch carry on, and push back works as before. A **paused** feature takes the task and stays paused.
4. **Declined:** the requesting task goes to needs you with the person's note and the usual options.
5. **The target feature was deleted, or never existed** (the agent named a project but no feature): the card offers **Start a new feature** in that project, with the request as its starting text. The requesting task's dependency then points at that new feature once its planner creates the task; until then it shows "waiting on a new feature in DAWGS".

### Seeing other features

Requirements, planning and assessor sessions get read-only tools:

- `list_features()`: every live feature, in every project: id, project and its path, title, phase, and one line of progress.
- `read_feature(id)`: its spec, task list (titles, `want`, `areas`, status, summaries) and files changed so far.

The requirements and planning briefs say to check for related work in progress, and in other projects where the work could depend on them, and to propose dependencies when the work truly needs another feature's task. Listing every project is fine at the scale of one person's Sennit (my call). Implementers get `announce` and `request_task` but not the listing tools; they get what they need in their first message (my call, to keep them on their task).

### Conflict warnings (same repo)

- **At planning time.** The planner's first message lists the other live features in the same repo, with their `areas` and the files their approved work has already changed. Where its plan overlaps, the planner sorts it like everything else: add a dependency so its task runs after the other one, adjust its plan to stay clear, or say so in its reply for the person to look at. The briefing asks it to mention overlaps it decided to live with in its plan summary.
- **While running.** When a task is approved, Sennit compares its changed files with the other live same-repo features' planned `areas` and changed files, and sends an `overlap` message to each that matches. Their assessor decides: absorb (for example, adjust a waiting task's `now` to mention the other change) or escalate.
- No merging, rebasing or blocking. A warning is information.

### Gates

Three new workflow gates, set per person with per-project overrides, like the others. Each feature follows its own project's settings (for a cross-project dependency, the dependent's for `dependencyStart` and `absorbChanges`, the target's for `taskRequests`).

| Gate | Options | Default |
|---|---|---|
| `dependencyStart`: start a blocked task when its dependencies are met | auto / ask | auto |
| `absorbChanges`: apply an assessor's absorbed result | auto / ask | auto |
| `taskRequests`: add a task another feature requested | auto / ask | ask |

`auto` for `absorbChanges` only covers what the assessor absorbed; escalations always come to the person.

### Sennit's tools for agents (additions)

| Tool | Roles | Effect |
|---|---|---|
| `list_features()` | requirements, planning, assessor | lists live features in every project |
| `read_feature(id)` | requirements, planning, assessor | one feature's spec, tasks, changed files |
| `announce(summary)` | implementer, fixer | adds an `announce` message; Sennit routes it |
| `register_link(paths)` | implementer, fixer | marks untracked files as local links; Sennit adds them to the clone's `.git/info/exclude` |
| `request_task(featureId, task, why)` | implementer, fixer, assessor | adds a `task_request`; the caller's task depends on it (an assessor's request makes a waiting task of its own feature depend on it, named in the call) |
| `report_assessment(result, calls[], taskEdits[], reasoning, requestSize?)` | assessor | as above |

`save_tasks` accepts qualified `dependsOn` references. As before, no tool sets a status, and every input is validated by the server.

### UI

Settled in a mockup round with the user on 2026-12-10. The mockups are in `.superpowers/brainstorm/16968-1796953236/content/` (`panel-connections.html`, option A; `inbox-cards.html`, option A; `sidebar-line.html`, option A).

- **Task panel (the 380px panel): inline on tasks, plus a strip.** No tabs, no folds.
  - Under the stages, a strip of chips shows the connections in both directions: "← waits on DAWGS · query option" (amber), "→ BHE · enterprise query UI waits on this" (neutral). Each chip opens that feature.
  - A blocked task's row says what it waits on, linked, with that task's status: "Waiting on DAWGS · task 3: add the query option, which is in agent review".
  - A task that another feature waits on says so: "BHE · task 1 waits on this".
  - **Calls made** sit on the task they changed, one line each ("Call made: DAWGS renamed `Query.Run` to `Query.Execute`; used the new name"), with a **why** link to the message and the assessor's session.
  - **Before you land** (landing notes) is a small box below the task list.
  - A full message log (everything sent and received) isn't in the panel for now (my call); the calls, the waits and the cards cover what the person acts on. It can come later.
- **Inbox cards: answered in the card**, unlike today's feature cards (which only offer Open). They sit in the Needs you column (316px), name the feature they're about and, where it matters, the other feature. Each carries enough to decide, plus **Open**:
  - **Task requested by BHCE** (on DAWGS): the proposed task's title, the why, and the assessor's sizing ("small, in scope" in green, "changes the plan" in amber). **Accept**, **Edit…** (opens the task editor in the panel), **Decline…** (asks for a note), Open.
  - **An escalation** ("DAWGS changed something BHE relies on"): the assessor's summary and suggestion. **Apply suggested edits** (when it proposed some), Open, **Dismiss**.
  - **Ready to start task 2** (`dependencyStart` on ask): "DAWGS task 3 → approved". **Start**, Open.
  - **N small changes to apply** (`absorbChanges` on ask): the calls, one line each. **Apply**, Open, **Dismiss**.
  - Priority: below needs-you and review cards, above push. Plan review and task review cards stay Open-only, since they need the task list or the diff in view.
- **Sidebar: the waiting side only.** A feature whose current task is blocked gets a new dot state, **waiting** (amber ◐), and the line "task 2/3 · waiting on DAWGS" (in amber). Upstream features look as today; "N waiting" on the upstream side was considered and left for later (the user: "A is plenty for now").
- The assessor's sessions open in the chat area like other roles' sessions.

### Designed for lanes

Not built here, but nothing should block them:

- Dependencies are task references that can name a feature; a lane adds no new kind of dependency.
- Message senders carry an optional lane.
- `blocked` is a per-task status, so several tasks of one feature can be blocked or running independently once lanes exist.
- The planner already sees `areas` and `dependsOn`; lanes come from the same breakdown.

## Constraints

- Cross-platform as always: paths with `path` functions, compared case- and slash-insensitively on Windows; the link check searches both slash styles and both cases on Windows.
- Existing data reads unchanged: bare `dependsOn` ids, features without messages.
- Real CLI behaviour new here (the assessor as a role, a queued message to a live session at turn end) uses mechanisms already proven in `spikes/` and part 1; no new spike expected.

## Testing

- The dependency graph and the runner as pure modules: blocked tasks, met dependencies, gates, lost dependencies, cycles across features, restart and resume.
- Routing as a pure function: who receives each kind.
- The fake Claude gains an assessor mode and the new tools, so a two-feature flow runs end to end: A runs, B plans with a dependency on A, B blocks, A's task is approved, B starts with a snapshot; a `request_task` round trip; a done feature reopening.
- The link check against commits containing snapshot and clone paths in both slash styles.
- Snapshots and a submodule case in temp repos, on all three OSes in CI.
- UI: component tests plus a browser screenshot check of the new panel parts.

## Left to the builder

- The message table's schema, the qualified-reference format, and the chain id.
- The quiet period before an assessor runs.
- How `areas` text is matched against file paths.
- The brief wording for the assessor and the additions to the requirements, planning and implementer briefs, within the rules above.
- How snapshots are created (a `git worktree` of the upstream clone, a `--local` clone, or `git archive`) and when unused ones are removed.
- Where the "finished for now, waiting on a request" state lives on a task.
