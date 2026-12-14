---
status: active
decided-by: user
summary: A live plugin runs in a sandboxed frame on Sennit's own address and reaches abilities only through a bridge the page relays to the server; the agent edits it in a work folder and saves versions into the database.
terms: Live plugin
---

# Live plugins run in a sandboxed frame

Context: live plugins are code an agent writes and the person runs (`docs/domain/interface/decisions/2026-12-13-live-plugins-act-themselves.md`), while the Sennit page can answer decisions and holds the session token. Three ways to build them were weighed on 2026-12-13: a sandboxed frame on the same address with a message bridge; plugins on a second address that call the server with their own token; and a plugins folder that is the plugin, with no saved versions.

Decision: a plugin runs in a frame sandboxed to scripts only, so the browser treats it as a foreign origin that cannot read the Sennit page, its storage or its token. It asks for abilities through a message bridge; the page relays each request to the server, which checks the ability's gate (`docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`). While a plugin is being built the agent edits it in a work folder and the frame reloads; a save stores the folder as a new version in the database, and that save is where Sennit notices a newly declared ability.

Why: the user chose it on 2026-12-13. A second address would need a second SSH tunnel for remote use and a change to the server's pinned Host check (`server/http/security.ts`). A folder without saves gives Sennit no moment to see a new version or a new ability, and goes against keeping everything in one database (`docs/domain/store/decisions/2026-12-08-everything-lives-in-one-database.md`). The cost is the bridge itself, which is new code to build and test.
