---
status: active
decided-by: user
summary: An approved plugin command asks again, listing the files, when the plugin changed a script, build file or file the command names since the person last allowed it, or any file at all for commands that run project code; ordinary source edits do not re-ask.
terms: Live plugin, Gate, Gate ask
---

# An approved plugin command asks again when its files change

Context: `docs/domain/gates/decisions/2026-12-13-a-new-plugin-command-asks-even-when-commands-are-allowed.md` approves a command by its program and arguments. A plugin that can also write files can change what those words do without changing them: rewrite the script, replace the wrapper, edit the build file. A hostile plugin, for example an agent steered by prompt injection, could do this while the person is not watching closely. The person wants per-command approval to show overreach and to stop a hostile plugin. An ask whose words have not changed would be clicked through, so the ask has to show something the person can judge. The design is `docs/superpowers/specs/2026-12-13-live-plugins-command-re-ask-design.md`. The person approved it on 2026-12-13.

This builds on the earlier decision and does not supersede it. A new command still asks first, and always allow still approves that exact command and sets the gate to allow. What changes is that an approved command can lose its approval's effect and ask again.

Decision:

-   An approved command asks again before it runs when the plugin has written or deleted a sensitive file in that project since the person last allowed that command. Sensitive files are scripts, build and config files, and files the command's own words name.
-   The ask lists the files the plugin changed, so the person can judge them. Any allow marks those changes as seen for that command.
-   A command that runs the project's own code without naming it (test runners, package managers, make and the like) asks again after any file the plugin changed, not only sensitive ones.
-   Ordinary source and data edits do not re-ask a command that does not run project code. A plugin that resolves a conflict and then refreshes with `git diff` stays smooth.
-   What the plugin changed is remembered across restarts of Sennit, so waiting it out does not help.
-   The exact lists of sensitive files and of programs that run project code are tuning, not part of this decision. They live in the design doc and in the code, and are meant to be extended.

Why: the person chose a named list over failing closed on every change (which would make the diff viewer ask after every source edit), and chose the middle option for commands that run project code: any change re-asks for those, because `npm test` runs whatever source the plugin last wrote. A residual hole remains for an unlisted build system until it is added to the list.

This is an interim safety net. The intended long-term answer is a narrower, purpose-built plugin API that has these concerns designed in, instead of open-ended abilities (write anything, run declared commands) with scary edges.
