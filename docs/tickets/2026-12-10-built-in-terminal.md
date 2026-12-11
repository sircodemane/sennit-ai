---
title: A built-in terminal, so you can run your own commands without leaving Sennit
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/6
found: 2026-12-10, the user asked for one
---

## Now

Sennit has no place to run your own commands. To check a feature's clone, run its tests or look at `git log`, you switch to a terminal window, cd to the project or clone folder, and come back. That is the window-jumping Sennit exists to avoid (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, "What Sennit is").

## Want

To be designed with the user before building. The core: a terminal inside Sennit that opens in the folder of the session or feature clone you are looking at, for your own commands. Claude sessions stay in the chat UI.

## Notes

- **The overview spec lists "a terminal emulator in the browser" as an anti-goal.** That decision ("Rejected", same spec) was about hosting the `claude` CLI in a browser terminal in place of the chat UI. The spike (`spikes/pty-terminal/`: xterm.js + `@lydell/node-pty`) worked, but on Windows the user found it very poor: copy and paste didn't work, the workaround left ghost text and stray characters, and Shift+Enter didn't work. This ticket is a terminal for the user's own shell, not for Claude, but it would meet the same problems. Settle them first, and update the anti-goal once the design is agreed.
- Things to decide:
  - Where it lives: a panel under the session, a tab, or its own page. It competes for the same width as the subagent panel (`2026-12-10-subagent-panel-hidden-at-1280.md`).
  - Which shell: the user's login shell on macOS and Linux; PowerShell, cmd or Git Bash on Windows.
  - Whether a terminal outlives a page reload (the spike replayed scrollback on reconnect) and a Sennit restart.
  - Whether it stops with the session or feature it was opened from, and how its process tree is killed (`server/claude/kill-tree.ts`, `server/claude/job-object.ts`).
- Security: anyone with the page's token can already drive Claude sessions, so a shell adds no new kind of access. It does add commands that no gate checks, which is fine for the person's own typing but should be said plainly in the design.
- Native dependency: `@lydell/node-pty` ships prebuilt binaries, so no compiler is needed (the overview's rule), but check that it has prebuilt binaries for every platform in the CI matrix.
