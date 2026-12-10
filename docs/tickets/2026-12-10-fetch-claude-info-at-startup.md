---
title: Models, effort levels and the account are missing until the first session starts
type: qol
status: open
found: 2026-12-10, the user's first run of Sennit on a new machine
---

## Now

On a first run (an empty `~/.sennit`), the New session form offers only `default`, `opus`, `sonnet` and `haiku` by their raw names, with no effort levels to choose (`FALLBACK_MODELS`, `web/src/components/NewSessionForm.tsx:13`; levels come from `supportedEffortLevels`, `:43`). The health strip and Settings show no account (`server/health.ts:49`). Everything fills in once a session has started.

## Why

- The model list (with display names and effort levels), the account and the CLI version all come in Claude's reply to the `initialize` handshake (`server/claude/connection.ts:290-322`), which Sennit sends when it starts a session.
- Only a real session saves them: on `session.ready`, `SessionManager` writes them to `settings.cache` and the page gets a `settings` broadcast (`server/sessions/manager.ts:586-589`, `server/app.ts:198-202`). Nothing else fills the cache.
- The cache is saved, so this mainly hits the first run. It also goes stale: models added by a Claude Code update, or a change of account, show only after the next session starts.

## Want

- When Sennit starts, it fetches this information from Claude in the background, without waiting for a session. The New session form, the Settings page and the health strip have it straight away; the page updates through the usual `settings` broadcast when it arrives.
- The fetch never appears as a session: no session row, no entry in the session list, no log, no events, nothing in the inbox, and no transcript in Claude's own session history if that can be avoided.
- It costs nothing: no message is sent to Claude, so no model turn and no tokens. The `initialize` reply comes before any message.
- It runs again when what it reports may have changed: the Claude path is changed in Settings, the health check's Re-check runs, or the health check finds a different CLI version.
- If it fails (Claude missing, too old, not signed in, a timeout), Sennit starts normally with whatever is cached. The health strip already reports a missing or old Claude, and this adds no second error for the same cause. A failure is logged to the console.
- When it's done, the Claude process is gone: closed after the reply, and killed by the same process-tree code as a session (`server/claude/kill-tree.ts`, the Windows job object) if it doesn't exit.

## Test first

- `server/app.test.ts` (with the fake Claude): starting Sennit with an empty cache fills `settings.cache.models`, `account` and `cliVersion` without creating a session (`manager.list()` stays empty, and the event stream's `snapshot` lists none), and broadcasts `settings`.
- The fetch failing (the fake Claude exits during start-up) leaves the cache as it was and Sennit still starts.

## Notes

Proposed by Claude:

- Use the connection layer directly, not `SessionManager`: spawn, complete `initialize`, read `ConnectionInfo` (`connection.ts:27`), close. The manager is what makes a session visible, so going around it keeps the fetch out of the session list by design, with no hidden flag to filter on. `saveCache` can then be shared by the fetch and `session.ready`.
- Things to check against the real CLI:
  - Starting `claude -p` runs the person's own `SessionStart` hooks and loads their plugins and MCP servers. That may take time or have side effects (a hook that writes notes, an MCP server that needs a login). Is there a lighter way to get the same reply: a flag that skips hooks or MCP, or a subcommand that lists models?
  - Whether a start-up with no message leaves a session in Claude's own history (`~/.claude/projects/…`). If it does, pass `--no-session-persistence`, if this CLI version supports it.
  - Which folder to start it in. The person's home or Sennit's home avoids loading any one project's `.claude/settings.json`. But a project's settings can change which models are offered, so the global list may differ from what a session in that project sees.
- Related: `2026-12-10-model-and-effort-per-workflow-step.md`, whose per-step model and effort pickers need this list as well.
