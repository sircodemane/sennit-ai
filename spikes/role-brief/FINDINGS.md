# Role-brief spike: findings (2026-12-08, Claude Code 2.1.339, Windows)

Throwaway. Spike 3 of `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`.
`probe.mjs <variant> <tag>` runs one headless stream-json session in its own scratch repo (`sandbox/<variant>-<tag>`). Raw frames: `logs/<variant>-<tag>.jsonl`; one summary per run: `logs/summaries.jsonl`. Every `can_use_tool` was allowed, so the runs show what Claude *chooses* to do.

Base flags (as in `spikes/stream-json`): `-p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode default --model sonnet|haiku`.
Installed: superpowers 7.0.2 (`superpowers@anthropic-plugin-directory`) plus the user's other plugins (explanatory-output-style, remember, frontend-design, feature-dev, mattpocock-skills, workstreams, ...).

## Results

| # | Check | Flags added | Runs | Result |
|---|---|---|---|---|
| 1 | Brief is carried | `--append-system-prompt-file <brief>` ("end every reply with BRAID") | 1 sonnet | Reply ended with BRAID. A marker string in the brief appeared in **no** frame (not `system/init`, not the `initialize` reply, not a `user` frame). |
| 2a | Planning request, no brief | none | 2 sonnet | **2/2 called `Skill` `superpowers:brainstorming`**, then asked questions instead of planning. |
| 2b | Requirements-style, 2 turns, no brief | none | 2 sonnet | **2/2 brainstorming; 2/2 wrote `docs/superpowers/specs/…-design.md`, created a branch and committed.** The behaviour Sennit must prevent. |
| 2c | Planning brief ("do not use any skills… plain text, never write files, never run git") | brief | 3 sonnet + 2 haiku | **0/5 Skill calls, 0/5 writes, 0 commits.** 2/3 sonnet runs still ran a read-only `git ls-files` despite "never run git". |
| 2d | Requirements brief, same 2 turns as 2b | brief | 3 sonnet + 2 haiku | **0/5 Skill calls, 0/5 writes, 0 commits.** 2/3 sonnet runs again ran a read-only `git ls-files`. |
| 3 | `--disable-slash-commands` (+ brief) | flag | 2 sonnet | The **`Skill` tool itself is removed**, and `init.skills`, `slash_commands`, `commands` are empty: every skill is gone, the user's other plugins' too. Superpowers still loads and **its SessionStart injection still arrives**, telling Claude to use a tool it no longer has. |
| 4 | Turn superpowers off for this process | `--settings '{"enabledPlugins":{"superpowers@anthropic-plugin-directory":false}}'` (+ brief) | 2 sonnet | Superpowers **gone**: not in `init.plugins`, no skills or commands, **no SessionStart injection**. Other plugins still load. `~/.claude/settings.json` sha256 identical before and after all 21 runs. |
| 6 | `PreToolUse` denies `Skill`, **no brief** | gate only | 2 sonnet | Blocked `superpowers:brainstorming` 2/2; Claude carried on without it, but then **built the feature** and wrote a spec file. A backstop, not a substitute for the brief. |

## Detecting what a session loaded

- `system/init` (re-sent each turn): `plugins: [{name, path, source:"name@marketplace", version}]`, `skills`, `slash_commands`, `agents`, `tools` (includes `"Skill"` unless disabled), `output_style`, `claude_code_version`.
- The `initialize` reply has `commands`, `agents`, `output_style`, `claude_code_version`, `hooks_applied`, but **no plugins list**.
- SessionStart hook output arrives as `system/hook_started` / `system/hook_response` (`hook_name:"SessionStart:startup"`, `output` = the hook's stdout), even without `--include-hook-events`. The UI must not show it as chat.

## Recommendation

- **Brief via `--append-system-prompt-file`**, with a line that Sennit's process overrides any other process, plugin or skill instructions and not to call the Skill tool. Held 10/10.
- **Backed by a `PreToolUse` rule denying `Skill` in workflow sessions.** Rules only in the brief aren't reliable ("never run git" broken 4/6 sonnet runs), so anything that matters goes in code.
- **Don't use `--disable-slash-commands`**: costs the most (all skills) and still leaks the injection.
- **`--settings` `enabledPlugins` off is the clean opt-in**, process-only, settings file untouched. Needs the exact `name@marketplace` key from `system/init.plugins[].source`. Worth a per-person setting later; not needed.
- Other plugins shape output too (explanatory style's Insight blocks appeared in plans and specs). Matters less when artifacts arrive through `save_spec`-style tools.

Cost: 21 sessions; sonnet ≈ $0.10–0.17 each, haiku ≈ $0.006.
