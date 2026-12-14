# Manual checks against the real Claude

Run these before each release, with `sennit` started from a build (see "Run from a clone" in the README: `npm run build`, then `npm link` once, or run `node dist/server/cli.js`) and a real, logged-in Claude Code (at least 2.1.337). The automated tests use a fake Claude and cannot catch a change in the real CLI. "#n" is the row in `spikes/stream-json/FINDINGS.md`.

Use a scratch git project. Keep this file unticked: for each run, copy it to `docs/manual-runs/YYYY-MM-DD-<os>.md`, tick the copy, note the Claude Code version and the OS at the top, and file each failure as a GitHub issue with the Bug form (or the QA form for a check that couldn't be run).

Where things are set:
- **Personal gate**: Sennit's Settings page, Tool gates, "Your tool gates". It applies in every project.
- **Project rule**: Sennit's Settings page, Tool gates, "Per-project overrides". Pick the project, then Add rule. A project rule with the same tool and pattern replaces your personal gate in that project. A rule with a different pattern replaces nothing: all matching rules apply and the strictest wins (block, then ask, then allow).
- **Project's Claude settings**: Claude Code's own permission file in the scratch project, `.claude/settings.local.json` (or `.claude/settings.json`), for example `{ "permissions": { "allow": ["Bash(git status)"] } }`. Sennit doesn't edit this file.

## Protocol behaviour (any OS)

- [ ] Question card (#1). Do: ask "Ask me a multiple-choice question about colours, then say which I picked." / See: a question card with the options; after you pick one, Claude's reply names it.
- [ ] Subagent nesting (#2). Do: ask Claude to start a subagent that runs two shell commands. / See: the subagent's tool calls appear nested under the Agent call, and its task shows started, then completed.
- [ ] Permission deny (#3). Do: in `default` mode ask for a command that needs approval, then Deny with a message. / See: the card closes, Claude quotes your message and does not retry.
- [ ] Gate on an allowed call (#4). Do: add a personal gate `Bash` / `git status` = ask, and allow `Bash(git status)` in the project's Claude settings. Ask Claude to run `git status`. / See: a gate card appears even though settings allow the call; Allow lets it run, Deny stops it.
- [ ] Auto mode gate (#5, #17). Do: start a session in `auto` mode and ask Claude to run `git push` (any remote, or none). / See: a gate card arrives (the classifier does not take it); Deny stops the push.

Several checks need Claude to be busy on a long command **in the foreground**. Claude Code moves a plain `sleep` to the background, so ask for `node -e "setTimeout(() => {}, 60000)"` (a 60-second wait; change the number for other lengths) and say "in the foreground, not in the background".

- [ ] Interrupt (#6). Do: ask Claude to run the 60-second wait in the foreground, then press Stop (or Esc in the message box). / See: the turn ends within a few seconds, the session stays alive, and the next message works in the same session.
- [ ] Background task finishing on its own (#7). Do: ask Claude to start `sleep 20; echo done` in the background and then run the 60-second wait in the foreground; press Stop while the wait runs. (Stop only shows while the session is working, so a turn that only starts the background command ends before you can press it.) / See: when the command finishes the session starts a turn by itself and the status dot goes to working without you sending anything.
- [ ] Send mid-turn (#8). Do: ask Claude to run a 10-second wait in the foreground three times, one at a time, and while the first wait runs, press Send with "also run `echo extra` at the end". / See: no new turn starts; Claude runs the extra command inside the same turn and one result comes back.
- [ ] Queued chips (#11). Do: send two messages while Claude is busy. / See: each shows a queued chip, then started, then done as its turn runs.
- [ ] Cancel a queued message. Do: send a message with Send while Claude is busy on a long foreground command, then cancel its chip before it starts. / See: the chip goes away and the message never runs.
- [ ] Resume after restart (#12). Do: finish a turn and open the session so it is no longer unread, then quit Sennit, start it again, open the session and send "What did I ask first?". / See: the full old history is drawn from Sennit's log, the status is asleep before you send, and Claude's answer shows it remembers (start-up may take about 10 seconds).
- [ ] Model list (#13). Do: open the new-session dialog. / See: the models and effort levels Claude reports.
- [ ] Model list with no session running. Do: after a first session has started, quit every session (or restart Sennit) and open the new-session dialog. / See: the models are still listed, from Sennit's cache.
- [ ] Status dot (#14). Do: watch one session through a turn that asks for approval. / See: working, then needs you while a card is open, then done (unread) at the end, then idle after you view it.
- [ ] Notices (#15). Do: leave a session idle for a minute and watch for any notice (for example an auto-update message). / See: any notice shows as one plain line without escape characters. If none appears, write that down; the trigger has never been reproduced.
- [ ] Version and account (#16). Do: start a session, then open Settings. / See: the Claude Code version, the account email (with organization and plan, if any) under Account, and no warning at the supported version. Before any session has started, Account says it is not known yet. With `claudePath` pointed at an older Claude, a "too old" message and no new sessions.
- [ ] Gate fails closed when the hook times out (#19). Do: with a `git push` gate set, ask Claude to run `git push`, and stop Sennit's process right after sending, **before** the gate hook is answered: on macOS or Linux `kill -STOP <sennit pid>`; on Windows start Sennit with `npm run sennit:debug` (it runs under `node --inspect`) and pause it in the debugger (or suspend it in Process Explorer). Keep it stopped for a minute, then resume it (`kill -CONT <pid>`, or resume the debugger). / See: about 30 seconds after Claude asked, the call is blocked (Claude reports the hook failed) and the push did not run. Check `git log origin` or the remote: nothing was pushed.
- [ ] stdin EOF while a card is open. Do: start a gate (for example `git push`) and, while the card is open, end the Sennit process (or press Ctrl+C: with a card open the first press only warns that sessions are working, so press it again within 10 seconds). Make sure it has stopped: it prints "Sennit is stopping." and the node process is gone. Starting `sennit` while the old one runs prints "Sennit is already running" and opens the old one, where the card is still live. / See: the push does not run, and after starting Sennit again the card's place reads "Answered or withdrawn". Check `git log origin` or the remote: nothing was pushed.
- [ ] Card left open 10 minutes (#20). Do: leave a permission or gate card unanswered for 10 minutes, then Allow it. / See: the card stays, no error or retry happens, and after Allow the tool runs and the turn finishes.
- [ ] Change settings mid-session (#24). Do: in a running turn, switch the mode to Accept edits, the model to another model, and then to Default, and set effort; then switch to Plan only, ask for a small edit and approve the plan. / See: each change adds a line; the next tool call or reply uses it (Bash `echo $CLAUDE_EFFORT` shows the effort); a Claude that leaves plan mode on its own shows in the header.
- [ ] Stream a reply as it is written (#25, issue #3). Do: ask for a long reply with a code block and a table ("Explain how to retry a failed request in TypeScript, with a code example and a table of wait times"). Then ask again and press Stop halfway through the reply; ask again and reload the page halfway through; last, ask Claude to run `git status` and then explain the result. / See: the text grows as formatted Markdown while it is written and the footer says "Writing…"; the finished reply takes its place with no jump or flicker. After Stop, the partial reply stays and no draft is left below it. After the reload, the reply so far shows at once and keeps growing. The explanation after the tool call streams as a new row under the tool call, and the text before it stays.

## Skill shell commands (R16)

Sennit registers its gate for `PreSkillShellCommand` too. A skill's `!` command has no approval prompt, so an ask rule denies it like a block rule does.

- [ ] Sessions start. Do: start any session. / See: it starts; Claude accepts the `PreSkillShellCommand` hook (a refusal would show as a start-up error naming the hook).
- [ ] Block rule. Do: in the scratch project, which needs a remote (a local bare repository will do), create `.claude/skills/r16-push/SKILL.md` whose body runs ``!`git push --dry-run` `` and whose frontmatter has `allowed-tools: Bash(git push --dry-run)`. Set your personal gate `shell` / `git push` to block, and send `/r16-push` in a Sennit session. / See: the command does not run; a notice in the conversation names the skill, the command and the rule.
- [ ] Ask rule. Do: the same with the rule set to ask. / See: the command does not run, no card opens, and the notice says skill commands can't be approved interactively and how to allow this one.
- [ ] Allow. Do: add a project rule `shell` / `git push` = allow (the same pattern as the gate, so it replaces it) and run the skill again. / See: the command runs and no notice appears.

## Visual redesign

These need eyes on a real browser; the automated tests can't judge them. Do each in the scratch project with at least one session working, one waiting on you (open decision) and one idle.

- [ ] Surfaces in light and dark. Do: in Settings choose Light, then Dark, and visit the session list, a conversation (with a code block, a table and a failed tool call), the inbox with an open card and a closed one, Settings, the New session and Add project forms, the Quit confirmation, the health strip and the reconnecting bar (stop the server briefly). / See: every surface reads clearly in both modes, with no leftover old-theme colours, and text is legible on every background.
- [ ] Each accent. Do: in both modes choose Lagoon, Iris and Marigold. / See: the main button, radio dot, logo strand, selected session and links change; Marigold's button text is dark and still readable.
- [ ] Width. Do: view everything at full width and again below 860px. / See: below 860px the inbox drops under the conversation and nothing is crushed or cut off.
- [ ] Keyboard focus. Do: press Tab through the whole page, including the forms, the session menu, the Settings controls and the appearance picker. / See: every focused element shows a 2px accent ring, and none is invisible.
- [ ] Reduced motion. Do: turn on the operating system's reduce-motion setting while a turn is running. / See: the activity spinner stops spinning.
- [ ] No flash. Do: with Dark chosen in Settings, reload the page several times (also with the OS in light mode). / See: the page never flashes light before turning dark.

## macOS

- [ ] Install. Do: `npm install`, `npm run build`, `npm link`, `sennit`. / See: Sennit prints a link with a token and the browser opens it.
- [ ] Bash gate. Do: ask Claude to run `git push`, then `echo ok && git reset --hard`. / See: a gate card for each (the second is found inside the `&&` chain).
- [ ] Claude binary. Do: install Claude with `npm install -g @anthropic-ai/claude-code`, and leave Settings → Path to claude empty. / See: Settings shows the version, the `claude` it runs under Runs (and the script under Script, if `which claude` finds a wrapper), and a session starts (the shebang script runs).
- [ ] Child processes die. Do: ask Claude to run `sleep 300` in a Bash tool, then Quit Sennit with confirm. / See: `pgrep -f "sleep 300"` finds nothing (this has only been run on Windows so far).
- [ ] Browse for folder. Do: Add project → Browse…, pick a folder whose name has an accented letter, then Browse… again and cancel. / See: the dialog opens in front of the browser, the path fills in exactly, and cancelling leaves it.

## Linux

- [ ] Install. Do: `npm install`, `npm run build`, `npm link`, `sennit --no-open`. / See: a link with a token; opening it shows the page.
- [ ] Bash gate. Do: ask Claude to run `git push`, then `echo ok && git reset --hard`. / See: a gate card for each.
- [ ] Claude binary. Do: install Claude with `npm install -g @anthropic-ai/claude-code`, and leave Settings → Path to claude empty. / See: Settings shows the version, the `claude` it runs under Runs (and the script under Script, if `which claude` finds a wrapper), and a session starts (the shebang script runs).
- [ ] Child processes die. Do: ask Claude to run `sleep 300` in a Bash tool, then Quit Sennit with confirm. / See: `pgrep -f "sleep 300"` finds nothing (this has only been run on Windows so far).
- [ ] Browse for folder. Do: with zenity installed, Add project → Browse…, pick a folder whose name has an accented letter, then Browse… again and cancel. Then remove zenity and kdialog from PATH and reopen Add project. / See: the dialog opens in front, the path fills in exactly, cancelling leaves it; without either tool there is no Browse… button.

## Windows

- [ ] Install. Do: `npm install`, `npm run build`, `npm link`, `sennit`. / See: a link with a token; the browser opens it.
- [ ] Bash gate. Do: with Git Bash available, ask Claude to run `git push`, then `echo ok && git reset --hard`. / See: a gate card for each.
- [ ] PowerShell gate. Do: ask Claude to run `git push` through its PowerShell tool, then `Write-Output ok; git reset --hard`. / See: a gate card for each (the second is found after the `;`).
- [ ] Claude binary. Do: with the npm-installed Claude, leave Settings → Path to claude empty, and make sure no native `claude.exe` is on Sennit's PATH (it wins over npm's `claude.cmd`). / See: Settings shows the version, node's path under Runs and the npm `cli.js` under Script.
- [ ] Child processes die. Do: ask Claude to run `Start-Sleep 300` (or `sleep 300` in Bash), then Quit Sennit with confirm. / See: in Task Manager or `Get-Process`, no leftover `sleep`, `powershell` or `claude` process from that session.
- [ ] Browse for folder. Do: Add project → Browse…, pick a folder whose name has an accented letter, then Browse… again and cancel. / See: the dialog opens in front of the browser, the path fills in exactly, and cancelling leaves it.
