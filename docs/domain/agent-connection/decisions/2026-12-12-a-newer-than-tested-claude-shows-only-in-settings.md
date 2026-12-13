---
status: active
decided-by: user
summary: A Claude Code newer than the tested version shows a quiet note in Settings, not in the health strip, because it still runs.
terms: Tested version, Health strip
---

# A newer-than-tested Claude Code shows only in Settings

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`) put the "newer than the version Sennit was tested with" note in the health strip. The code later moved it: `server/health.ts` still reports the status as `newer`, but `web/src/components/HealthStrip.tsx` shows no strip for it and Settings shows the note (comment in `server/claude/version.ts`, test in `web/src/components/App.test.tsx`). The user, stated on 2026-12-12, confirmed the code's behaviour as the decision.

Decision: a Claude Code version newer than `TESTED_CLI_VERSION` runs normally and its note appears only in Settings. The health strip is kept for problems, such as a version below `MIN_CLI_VERSION`.

Why: the code gives the reason: a newer version still runs, so it is not worth a strip (comment in `HealthStrip.tsx`). The trade-off is that someone who never opens Settings does not see that they are past the tested version.
