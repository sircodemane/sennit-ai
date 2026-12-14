---
status: active
decided-by: user
summary: A live plugin can never write or delete anything inside a .git folder, whatever its gates, and the check is made on the path as written and again after links are followed.
terms: Live plugin, Gate
---

# A plugin never writes inside a .git folder

Context: a live plugin can write and delete project files through an ability the person sets to allow, ask or block (`docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`). A person who sets that gate to allow, or answers an ask with always allow, has not thought about every folder the plugin could reach. The folder git keeps inside a project holds hooks: a file written into `.git/hooks` runs as code the next time the person commits, so a file write would become code running outside every gate.

Decision: a plugin cannot write or delete anything inside a `.git` folder, whatever the gate says. Any path with a segment named `.git`, in any letter case, is refused. The check is made on the path as the plugin wrote it and again on the real path after links are followed, so a link to a `.git` folder from another folder does not get around it. The refusal happens before the person is asked, so no ask is ever shown for it.

Why: the user chose it on 2026-12-13 because writing `.git/hooks` would let a plugin run code the next time the person commits. The cost is that a plugin cannot edit git's configuration or hooks even when the person wants it to, and has to leave that to the person or to a command they approve. A gate set to allow is not enough on its own to stand between a plugin and code that runs later.
