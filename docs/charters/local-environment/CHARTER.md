---
name: local-environment
description: Use when you start, stop or restart a process, run a build, or touch files outside the repo, on a machine where someone works on Sennit. Covers the running Sennit you must not disturb and how to run processes safely.
---

# Local environment

This is how to work on a machine where someone also uses Sennit, without breaking the Sennit they are working in.

## Where it applies

-   Starting, stopping or restarting any process: a server, a watcher, a test run, a browser.
-   Running a build.
-   Reading or writing files outside the repo, such as Sennit's home folder or a temporary folder.
-   Removing a git worktree.

## Terms

| Term                  | Meaning                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Running Sennit        | The Sennit the person on this machine uses as their working screen. It may be hosting the very session you are working in.                              |
| Live home             | The running Sennit's data folder, with its real sessions: `~/.sennit`, or wherever that person's `SENNIT_HOME` points.                                   |
| Live port             | The port the running Sennit listens on: 7373 unless that person changed it.                                                                             |
| Scratch home          | An empty folder you create for one test or experiment and pass as `SENNIT_HOME`.                                                                         |
| Long-running process  | A process that keeps running after the command that started it returns: a server, a watcher, a background job.                                         |
| Worktree              | An extra checkout of this repo made with `git worktree add`.                                                                                            |

## Rules

1. Never stop, restart or kill the running Sennit, or any process you did not start, on your own. When a change needs a restart, say so and let the person choose when.
2. The running Sennit serves the built copy in `dist/`. Source edits, tests and branches do not change it. `npm run build` rewrites `dist/` under it: that is allowed, but say that reloading the page picks up web changes and that server changes need a restart.
3. Never point a test, screenshot or experiment at the live home or the live port. Use a scratch home and a spare port.
4. On Windows, start a long-running process from PowerShell, not from Git Bash. Killing a Git Bash background job leaves its child processes running and the port still taken; a process started from PowerShell stops with its whole tree.
5. Before you remove a worktree you worked in, move every shell you have out of it. Windows will not delete a folder a shell is sitting in, and the removal leaves an empty folder behind.

## Not allowed

-   Stopping, restarting or killing the running Sennit or node processes you did not start (rule 1).
-   Running anything against the live home or the live port (rule 3).
-   Starting a long-running process from Git Bash on Windows (rule 4).

## Commands

Run each command from the repo root.

| Command                        | What it does                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `npm run build`                | Rewrites `dist/`, which the running Sennit serves (rule 2).                    |
| `git worktree remove <path>`   | Removes a worktree. Move your shells out of it first (rule 5).                 |

## Steps

1. Before you start a process, check whether it needs a home folder or a port. If it does, create a scratch home and pick a spare port (rule 3).
2. On Windows, start long-running processes from PowerShell (rule 4). Stop every process you started before you finish.
3. If your change needs the running Sennit restarted, tell the person and stop there (rule 1).
4. After `npm run build`, tell the person what a reload or a restart would pick up (rule 2).
5. Before removing a worktree, move your shells out of it (rule 5).
6. When information is missing, ask (a subagent returns the question). Never guess.

## Check

No CI job can see this machine. Before you report done, check what you did against the Rules: nothing you ran used the live home or port, every process you started is stopped, and you did not stop anything you did not start.
