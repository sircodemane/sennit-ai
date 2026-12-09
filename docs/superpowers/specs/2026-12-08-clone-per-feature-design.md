# A clone per feature instead of a worktree

Project 2 of 3 on the way to parallel workstreams (1: the SQLite store, done; 3: workstreams that talk to each other). Supersedes the "Branch and worktree" section of `2026-12-08-sennit-part2-workflow-slice-design.md`.

## Intent

Each feature's work happens in its own full git clone, made from the person's project folder, instead of a git worktree. Sennit pushes the feature's branch back into the person's checkout as tasks are approved. The person pushes it to GitHub (or wherever) themselves.

**Why** (the user, 2026-12-08): following advice from a more experienced colleague, who has built a similar tool. Worktrees feel clunky and immature. Clones match how a developer on the team works: clone the repo, make a branch, push it. A clone is an ordinary repo, so nothing worktree-specific can go wrong: no branch locked by another worktree, no shared lock files or hooks, no tools confused by a `.git` file.

## Goals

- A feature's work never touches the person's checkout except through a push of the feature's own branch, made by Sennit.
- The branch `sennit/<slug>` shows up in the person's checkout as tasks are approved, so they can watch progress and push it on with their own tools.
- Ignored files the project needs (`.env` and the like) are present in the clone and can't be changed there.
- The worktree code goes away completely.

## Non-goals

- Pushing to GitHub or any real remote. The team is wary of agents pushing; a later, gated "push to remote" step can run from the person's checkout (`git push origin sennit/<slug>`) without touching their working files.
- A Sennit-held bare repo per project acting as a hub. Useful in project 3, when streams fetch each other's work; easy to add then.
- More than one stream per feature, conflict checks (project 3).
- Choosing where clones live per project (see Constraints).

## Anti-goals

- Agents pushing anywhere. Sennit pushes; agents only commit.
- Force-pushing, or overwriting anything in the person's checkout. A push git refuses stays refused, and the person is told.
- Losing work: deleting a feature must not silently drop commits that never reached the checkout.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | `git clone --local` straight from the project folder | Fully independent repo. On the same drive, git hardlinks the object files, so it's fast and nearly free on disk; nothing done in the checkout (gc, deleting branches) can break it. Across drives git copies `.git` in full. |
| B | A bare repo per project kept by Sennit; clones made from it and pushed to it; Sennit forwards branches to the checkout | The colleague's "bare clone" idea. A second hop and a second repo to keep in step, for no gain until project 3. |
| C | `git clone --shared` (borrow the checkout's object store) | Cheapest, but git warns that gc in the source can remove objects the clone needs and corrupt it. Dropped. |

The user chose A. Where the branch goes was also decided (the user, 2026-12-08): back into the person's own checkout, not a real remote and not a Sennit hub.

## Constraints

- Cross-platform (Windows, macOS, Linux equally). Paths built with `path` functions, compared case- and slash-insensitively on Windows, as today.
- On the user's machine `~/.sennit` is on C: and projects are on D:. Hardlinks can't cross drives, so each clone is a full copy of `.git`. Acceptable for now; a per-project "clones live here" setting is the fix if it ever matters, not part of this project.
- Claude Code shares auto memory and approvals between worktrees of one repo. Each clone is a separate repo to it, so feature sessions get their own. Accepted.
- Every automatic action is a gate the person can set (auto / ask / off), enforced by Sennit's code.

## Design

### Making the clone (the `prepare` step)

When the run starts, as today:

1. Sennit clones the project's git root with `git clone --local --no-checkout <gitRoot> ~/.sennit/clones/<project-id>/<slug>`. Location as before with `worktrees` renamed to `clones` (my call).
2. It creates and checks out `sennit/<slug>` at the commit the project folder's `HEAD` is on (the base commit, as today).
3. **The clone can't push** (my call). The clone's `origin` is the person's checkout (that's what `--local` from a path gives), so it can fetch, but its push address is set to something that fails (`git remote set-url --push origin <unusable>`), so an agent's plain `git push` errors. This is a guard against accidents, not a security boundary: an agent can still name a path explicitly, and that is the gate layer's job, as for any command.
4. It copies in the ignored files matched by the project's `.worktreeinclude` (unchanged: same file, same rules, same matcher in `worktree-include.ts`). The name stays because Claude Code reads the same file for its own worktrees, so the person keeps one file (my call).
5. **Copied files are read-only** (the user's choice, from the colleague's tool): every copied file gets its write permission cleared (`chmod` to read-only; on Windows that sets the read-only attribute). Directories stay writable.
6. The project's setup command runs in the clone, unchanged.

If the project folder is a subfolder of its git root, the clone covers the whole repo and sessions run in the matching subfolder, as today. If `sennit/<slug>` already exists in the checkout, or the clone folder already exists, Sennit stops and asks, as today (the slug picker already avoids both). If any step after the clone fails, Sennit deletes the clone it just made, so Retry starts clean.

### Pushing back

Sennit runs `git push <gitRoot> sennit/<slug>:sennit/<slug>` from the clone, naming the checkout by path. Never `--force`.

- **When** (my call): after every approved task (any way a task becomes approved: review, "Approve anyway", the gate set to off). A push sends the whole branch, so a later push also carries anything an earlier failed one missed. A skipped task's commits go with the next push.
- **The gate** (my call): a new workflow gate `pushBack`, set globally and per project like the others: `auto` (default) pushes; `ask` puts one card per feature in the inbox ("Push `sennit/<slug>` to your checkout?") that is replaced rather than stacked as more tasks are approved; `off` never pushes, and the feature panel shows the clone's path and branch so the person can fetch it themselves.
- **When git refuses** (the person has `sennit/<slug>` checked out, so git won't update it; or they committed to it themselves, so the push isn't a fast-forward; or the checkout is gone): the run carries on, since the work is safe in the clone. Sennit puts a card in the inbox naming the reason in plain words ("Check out a different branch in your project folder, then Retry") with a **Retry push** button. A later successful push clears it. A failed push never blocks the next task (my call).
- **The feature panel** shows whether the checkout is up to date with the clone ("Pushed to your checkout" / "2 approved tasks not in your checkout yet").
- **Done**: when the last task is approved, the final push runs as above. The finished message names the branch in the person's checkout, or says the work is still only in the clone and why.

### Deleting a feature

As today, plus:

- The dialog's checkbox becomes "Also delete its clone at …".
- If the clone holds commits on `sennit/<slug>` that the checkout doesn't have, the dialog says so and that deleting the clone loses them (the branch in the checkout is kept, without them). Sennit does not push on delete; the person can Retry push first (my call: delete stays a pure delete).
- Removal clears the read-only flags before deleting, since Windows refuses to delete read-only files (git's own pack files can be read-only too).
- Claude sessions are stopped before the folder goes, as today.

### What changes elsewhere

- `WorktreeInfo` / `feature.worktree` become `CloneInfo` / `feature.clone` (same fields: branch, path, sessionCwd, baseCommit). The store has no features from before (the import found 0), so no migration; loading a row that still has `worktree` must not crash, and may ignore it.
- `GitOps`: `createWorktree` / `removeWorktree` / `deleteBranch` give way to `createClone`, `removeClone`, `pushBack` (and whatever "is the checkout behind" needs). `copyIncludes` gains the read-only step.
- The new-session folder picker lists the project folder, the repo's own git worktrees (the person may still make their own), and the clones of this project's features. Its error text says so.
- The task diff runs in the clone, as it ran in the worktree.
- Restart: a feature with a recorded clone reuses it, as with worktrees.

## Left to the builder

- The exact unusable push URL, and the exact wording of cards and panel lines.
- How "commits not in the checkout" is computed (e.g. `git rev-list` against the checkout's ref, fetched or read directly).
- Submodules and Git LFS: not handled specially; check that a clone of a repo using them fails clearly rather than oddly.
- Whether the push and its gate are a machine effect, a runner step after `approveTask`, or similar, following how `prepare` and `run_setup` are built.
