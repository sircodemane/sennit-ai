---
status: active
decided-by: user
summary: The Agent SDK's type definitions are the protocol contract; patch versions of Claude Code are assumed compatible, a minor-version gap is a low risk, and a major-version gap needs real testing.
terms: Agent SDK type definitions, Control protocol, Minimum supported version, Tested version
---

# CLI version tolerance

Context: the user, stated on 2026-12-09. The control protocol is Claude Code's internal wire format and not a documented interface (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § How Sennit talks to agents), so Sennit needs a rule for how far a Claude Code version may drift from the one it was built against.

Decision: the Agent SDK's type definitions are the protocol contract. Patch versions of Claude Code are assumed compatible. A minor-version gap is a low risk. A major-version gap needs real testing before it is trusted.

Beside it sits the code's runtime minimum, which is a separate, narrower check: `MIN_CLI_VERSION` (`server/claude/version.ts`, which is where the number lives; enforced when a session starts in `server/claude/connection.ts` and when Claude info is read in `server/claude/claude-info.ts`). Below it Sennit refuses to start sessions and says why. A version newer than the tested one (`TESTED_CLI_VERSION`, also in `server/claude/version.ts`) runs normally with a quiet note.

Why: the user made the statement while turning down a probe for a patch-level gap, because probing for every small gap would be effort spent on low risks. Derived, not stated: refusing every untested version would stop colleagues whenever Claude Code updates. Tolerance is therefore the default, scaled to the size of the version gap.
