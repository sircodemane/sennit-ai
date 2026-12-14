---
status: active
decided-by: user
summary: A plugin's commands gate decides how approved commands run, but a new or changed command always asks first; always allow approves that exact command and sets the gate to allow, and block refuses every command without asking.
terms: Live plugin, Gate, Gate action, Gate ask
---

# A new plugin command asks even when commands are allowed

Context: a live plugin may run commands it declares in its manifest, and that ability is a gate for the plugin set to allow, ask or block (`docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`). A gate on the whole ability leaves a gap: a plugin whose commands gate is allow could gain a new command, such as one that deletes files, and run it with no question. The design spec (`docs/superpowers/specs/2026-12-13-live-plugins-design.md`) closed that gap by approving commands one by one, and left open what always allow does on a command's ask. The user settled it on 2026-12-13.

Decision:

-   A command is identified by its program and its arguments, not by its name. Renaming a command changes nothing; changing what it runs makes it a new command.
-   A command Sennit has not approved before asks before its first run, whatever the commands gate says, including allow.
-   Always allow on that ask approves that exact command and also sets the plugin's commands gate to allow, so the person does not have to answer a second question to stop being asked about the others.
-   After that, the gate applies to approved commands: allow runs them without asking, ask asks every time, and block refuses them.
-   At block, every command is refused, including a new one, and nothing is asked.

Why: the user chose it on 2026-12-13. The person gets one click instead of two, and a command added or changed later is still asked about before its first run. Approving only that command and leaving the gate alone would ask the person a second time to relax the gate. Block stays absolute so that setting commands to block is the way back from an approval: the Abilities menu only shows each command's approval and has no way to forget one.
