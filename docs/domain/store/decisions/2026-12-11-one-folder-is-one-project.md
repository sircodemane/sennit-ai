---
status: active
decided-by: agent
summary: A folder is added as a project once: adding a path that resolves to an existing project returns that project, and projects already stored are never merged.
terms: Project
---

# One folder is one project

Context: inferred from the code, not stated in any spec. `ProjectStore.add` and `ProjectStore.load` in `server/store/projects.ts` resolve a path to its real location (links followed, short names expanded, letter case ignored where the system ignores it) before comparing. Dated by the commit that added the path resolution to the load (2026-12-11); the same-folder check on add dates from 2026-12-06.

Decision: when a person adds a path that resolves to the same folder as an existing project, Sennit returns that project and adds nothing. Paths already stored are resolved to their real location when the list loads, but two projects that end up sharing a folder are kept as two, never merged.

Why: derived from the code, which gives no reason in a spec. Without it, adding the same repo by two spellings of its path would split its sessions and features across two projects. Consequence of not merging: a person who ended up with two projects over one folder keeps both histories rather than losing one.
