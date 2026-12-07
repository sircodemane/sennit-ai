# Sennit

Sennit is a local app that runs many headless Claude Code sessions side by side. A web page shows every session, and a single inbox collects the questions, approvals and gates that need you.

## Requirements

- Node 22.18 or later
- Claude Code 2.1.337 or later, installed and logged in
- git, which Sennit runs to detect projects (a folder's repository root and its worktrees) and to show branch names

Sessions inherit your environment, so Bedrock, Vertex and other provider settings work as they do in the terminal. Sennit drops `CLAUDE_CODE_*` variables that belong to a Claude Code session it was started from, and keeps a list of known user settings (`PASS_THROUGH_ENV` in `server/claude/connection.ts`). If one of yours goes missing, add its name there.

## Run from a clone

```
npm install
npm run build
npm link
sennit
```

Sennit prints a link such as `http://127.0.0.1:7373/?t=...` and opens it. The token in that link is the key to the page: anyone who has the link can drive your sessions, so do not share it. A new token is made each time Sennit starts, so an old tab asks you to open the new link. The server listens on 127.0.0.1 only.

Options: `--no-open` (do not open the browser), `--port <n>` (default 7373).

## Development

Run these in two terminals:

```
npm run dev:server
npm run dev:web
```

`dev:server` starts Sennit with `--dev-origin http://localhost:5173` so the Vite page on port 5173 may call it. Open the link Sennit prints, but with the Vite address.

Other commands: `npm test`, `npm run typecheck`, `npm run build`. The tests use a fake Claude and never call the real one. Before a release, run through `docs/manual-checks.md` against the real Claude.

## Where data lives

Sessions, projects and settings are stored in `~/.sennit`. Set `SENNIT_HOME` to use another folder.

## Gates

A gate is a rule such as "ask before `git push`". Sennit checks every tool call before it runs, including calls your Claude settings already allow and calls made in auto mode. A gate either asks you, blocks the call, or lets it through. The starter rules ask before `git push`, `git merge`, `git rebase` and `git reset --hard`; edit them in Settings. If Sennit cannot answer a gate, the call is blocked rather than allowed.

Known limit: a gate sees the command Claude runs, not what is inside a file. If Claude writes a script file and then runs it, the gate sees only the run command, so commands inside the script are not gated.
