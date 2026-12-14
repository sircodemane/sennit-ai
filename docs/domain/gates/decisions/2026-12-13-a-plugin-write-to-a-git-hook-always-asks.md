---
status: active
decided-by: user
summary: A plugin's write or delete of a git hook, or of a file that configures hooks, always asks whatever the files gate says, and the ask has no always allow.
terms: Live plugin, Gate, Gate action, Gate ask
---

# A plugin write to a git hook always asks

Context: a live plugin whose files gate is allow can write files without asking. A git hook is different from other files because it runs when the person commits, not when the plugin runs a command, so the command re-ask (`docs/domain/gates/decisions/2026-12-13-an-approved-plugin-command-asks-again-when-its-files-change.md`) cannot catch it. Hooks can also live outside `.git` (Husky, a configured hooks folder), where an ordinary file write reaches them. The design is `docs/superpowers/specs/2026-12-13-live-plugins-command-re-ask-design.md`. The person approved it on 2026-12-13.

Decision:

-   A plugin write or delete of a git hook, or of a file that configures hooks, always asks, even when the files gate is allow. It is the one place where allow does not mean no question.
-   The ask says the file runs when the person commits.
-   That ask offers Allow once and Deny only. There is no Always allow.
-   Which paths count as hooks and hook configuration is tuning, not part of this decision. See the design doc.

Why: Always allow on this ask would quietly bring the hole back, because a hook runs without the person choosing to run anything. This also bypasses the person's gate setting on purpose, which would surprise a reader who expects allow to mean allow. Like the command re-ask, it is an interim safety net until a narrower, purpose-built plugin API exists.
