# Sennit

Sennit is a local app that runs many headless Claude Code sessions side by side. A web page shows every session, and a single inbox collects the questions, approvals and gates that need you.

## Requirements

- Node 24.15 or later
- Claude Code 2.1.337 or later, installed and logged in
- git, which Sennit uses to detect projects, show branch names, and give each feature its own clone that it pushes approved work back from

Sessions inherit your environment, so Bedrock, Vertex and other provider settings work as they do in the terminal. Sennit drops `CLAUDE_CODE_*` variables that belong to a Claude Code session it was started from, and keeps a list of known user settings (`PASS_THROUGH_ENV` in `server/claude/connection.ts`). If one of yours goes missing, add its name there.

## Run from a clone

```
npm install
npm run build
npm link
sennit
```

`npm run build` compiles the server to `dist/server/` and the page to `dist/web/`. The command itself is `dist/server/cli.js`, named `sennit` in the `bin` field of `package.json`. `npm link` is npm's own command, not a script in this project (so not `npm run link`): it installs this folder globally and puts a `sennit` command on your PATH that runs `dist/server/cli.js`. On Windows that's `sennit.cmd` and `sennit.ps1` in `%APPDATA%\npm`. After you change the code, run `npm run build` again; you don't need to link again. To remove it, run `npm unlink -g sennit`. To skip linking, run `npm run sennit` instead of `sennit`.

Sennit prints a link such as `http://127.0.0.1:7373/?t=...` and opens it. The token in that link is the key to the page: anyone who has the link can drive your sessions, so do not share it. A new token is made each time Sennit starts, so an old tab asks you to open the new link. The server listens on 127.0.0.1 only.

Options: `--no-open` (do not open the browser), `--port <n>` (default 7373).

## Use Sennit from another machine

Sennit listens on 127.0.0.1 only, so to drive it from another computer, reach it through an SSH tunnel. The machine running Sennit needs an SSH server (on Windows, install the optional OpenSSH Server feature).

On the machine that runs Sennit, start it on a port the other machine is not using, so both can run a Sennit at once:

```
sennit --port 7374 --no-open
```

Keep it running after you log out: start it in `tmux` or as a service rather than from an SSH session.

On the machine you sit at:

```
ssh -N -L 7374:127.0.0.1:7374 you@sennit-host
```

Then read the token from the other machine's `server.json` in its Sennit folder (`ssh you@sennit-host cat ~/.sennit/server.json`, or `type %USERPROFILE%\.sennit\server.json` if it runs Windows, whose SSH server starts commands in cmd) and open `http://localhost:7374/?t=<token>`.

Both ends of the tunnel must use the same port number. Sennit only accepts requests addressed to `localhost:<its own port>`, a guard against DNS rebinding, so a tunnel from local port 7375 to remote port 7374 gets "Host not allowed". A new token is made each time the remote Sennit starts, so read it again after a restart.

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

A project rule with the same tool and pattern replaces your personal gate in that project. When several different rules then match a call, the strictest action wins (block, then ask, then allow), however specific each pattern is: allowing `git push --dry-run` does not make an exception to a gate on `git push`. A shell command run by a skill cannot be approved interactively, so an ask gate denies it.

Known limit: a gate sees the command Claude runs, not what is inside a file. If Claude writes a script file and then runs it, the gate sees only the run command, so commands inside the script are not gated.

## License

Sennit is released under the [PolyForm Shield License 1.0.0](LICENSE.md). You may use, change and share it for any purpose, including commercial work, except to offer a product that competes with Sennit. Building your own projects with Sennit is fine; repackaging Sennit and selling it as a product is not.

The role briefs in `server/workflow/prompts/` are adapted from superpowers and stay under the MIT License; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
