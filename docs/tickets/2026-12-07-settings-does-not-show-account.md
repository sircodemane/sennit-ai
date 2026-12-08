---
title: Settings does not show the signed-in account
type: qol
status: done
found: 2026-12-07, manual check #16
closed: 2026-12-07, branch feat/settings-claude-details
---

## Now

The real CLI sends the account in its `initialize` reply (email, organization, subscription type; seen on 2.1.337 and 2.1.339). Sennit parses it (`parseAccount`, `server/claude/connection.ts:573`), caches it (`server/sessions/manager.ts:508`) and puts it in `health.account` (`server/health.ts:48`), but no web component reads `health.account`. The check expects the account email, so it cannot pass.

## Want

Settings shows the account next to the Claude Code version (email; organization and plan if present). Before any session has started the cache is empty, so say that no account is known yet rather than showing nothing.

## Notes

The account is the one Claude Code is logged in to. With a provider set (Bedrock, Vertex) there may be none; check what the CLI sends then.

## Done

Settings → Claude Code lists Account: email · organization · plan, from `health.account`. Before any session has started it says "Not known yet. It shows once a session has started." Manual check #16 now says to start a session first. Still unchecked: what the CLI sends with Bedrock or Vertex.
