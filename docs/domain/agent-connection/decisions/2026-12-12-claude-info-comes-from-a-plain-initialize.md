---
status: active
decided-by: user
summary: Sennit learns Claude's version, account and models by starting Claude in an empty folder with only local settings and sending a plain initialize, so none of the person's hooks run and no model turn happens.
terms: Claude info, Control protocol
---

# Claude info comes from a plain initialize in an empty folder

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Starting one) said Sennit "never starts a hidden Claude session just to learn" the model list, account and version, because that would run the person's SessionStart hooks unasked, and that the list fills in after the first session starts. The code later changed this: `fetchClaudeInfo` in `server/claude/claude-info.ts`, called from `server/app.ts` at start-up. The user, stated on 2026-12-12, confirmed the code's behaviour as the decision.

Decision: at start-up Sennit starts Claude in an empty folder with `--setting-sources local`, `--strict-mcp-config` and `--no-session-persistence`, sends a plain `initialize`, reads the version, account and models from the reply, and closes it. No message is sent, so no model turn runs. Not `--bare`, because that skips the login and the reply would carry no account.

Why: the spec's reason, not running the person's hooks unasked, still holds: only the empty folder's local settings load, so none of their plugins or hooks run. A consequence, not a stated reason: the model list and account are known before the first session, instead of only the plain aliases. The cost is one short Claude process at every start-up.
