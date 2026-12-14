---
status: active
decided-by: user
summary: A live plugin's manifest declares each command as a named list whose first word is the program and whose other words are its arguments, never as a single line of text.
terms: Live plugin
---

# A plugin command is a list of words

Context: a live plugin declares the commands it may run in its manifest, and they run without a shell (`docs/superpowers/specs/2026-12-13-live-plugins-design.md`). The spec wrote them as a line of text, such as `diff: git diff --no-color main`. Sennit identifies a command by its program and arguments when it approves it (`docs/domain/gates/decisions/2026-12-13-a-new-plugin-command-asks-even-when-commands-are-allowed.md`). Manifests are saved with each version of a plugin in the database, so the shape written now is the shape every saved version keeps.

Decision: the manifest holds commands as `"commands": { "<name>": ["<program>", "<arg>", ...] }`: a name, and a list whose first item is the program and whose other items are its arguments.

Why: the user chose it on 2026-12-13. With a line of text, Sennit would have to split it into words, and quotes, spaces and escapes would be read one way by Sennit and another by whoever wrote the line. That matters for a command the person approves by what it runs. A list has no quoting, so what the person approves is exactly what runs. The cost is that a command is a little harder to write by hand, which the agent writing the plugin takes on.
