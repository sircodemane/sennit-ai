---
status: active
decided-by: user
summary: Every workflow session blocks the Skill tool, and read-only roles also block file changes, through built-in rules the person does not edit.
terms: Built-in rule, Tool group, Gate rule, Workflow gate
---

# Workflow sessions get built-in rules

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Spikes, item 3 "Role briefs and plugins", and § The workflow, "Fresh sessions") and the connected workstreams spec (`2026-12-10-connected-workstreams-design.md`, which makes the assessor read-only). The code is `server/gates/builtin.ts`. The part 2 spec records the Skill block as the user's decision, after a spike showed superpowers taking over runs and committing a spec to the repo. The files-group block for read-only roles was the spec author's call ("my call", part 2 spec, § The workflow, "Read-only roles"), approved with the spec.

Decision: every session Sennit's workflow starts carries a built-in rule that blocks the Skill tool, with a reason telling Claude to follow its Sennit brief. Requirements, planning, reviewer and assessor sessions also carry a built-in rule that blocks the files tool group. Built-in rules are not stored in settings, are not shown for editing, and come before the person's rules so their reason is the one Claude sees. Plain chat sessions have neither.

Why: rules held only in a role's instructions leaked in the spike (a read-only role still ran git), so anything that matters is a code gate. Blocking skills keeps Sennit, not an installed plugin, in control of the workflow. The files block does not stop a shell command from writing a file, so the brief still tells read-only roles not to change files.
