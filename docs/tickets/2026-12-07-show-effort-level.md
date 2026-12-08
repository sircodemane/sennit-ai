---
title: The session header shows the model but not the effort level
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, b5c8a5d
---

## Now

The conversation header shows the session's title and model (`web/src/components/Conversation.tsx:112-114`), not its effort level. The level is already known to the page: it is chosen in the new-session form, stored on the session (`SessionSummary.effort`, `shared/types.ts:52`, set at `server/sessions/manager.ts:145-154`) and passed to Claude as `--effort` (`server/claude/connection.ts:130`).

## Want

The header shows the model by its display name, with the effort level next to it, for example `Opus 5.5 · high effort`. A session started with "Model default" (`web/src/components/NewSessionForm.tsx:93`) has no stored level, and Claude's model list doesn't say which level is a model's default, so it shows `default effort`.

The display name comes from the cached model list (`settings.cache.models`: `value`, `displayName`, `description`). Today the header shows the raw value (`default`, `opus`), which for `default` says little: its display name is "Default (recommended)" and its description names the model ("Opus 5.5 · …"), so for `default` show the model named in the description if it can be read reliably, else the display name. When the model isn't in the cache, fall back to the raw value. (The user asked for the display name, 2026-12-07.)

## Notes

- The effort level can't change mid-session in Sennit today, so the stored value stays accurate. If changing model or effort mid-session is added later (FINDINGS #13: `set_model` works mid-session), the header must follow the live value.

## Test first

In `web/src/components/Conversation.test.tsx`: a session with `effort: 'high'` shows "high effort" in the header; a session without one shows "default effort". A session on `opus` shows "Opus 5.5" when the cache has it, and `opus` when the cache is empty.
