---
status: active
decided-by: user
summary: Removing a project takes it out of Sennit's list but leaves its folder, its sessions and its features untouched.
terms: Project, Local store
---

# Removing a project keeps its history

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Projects) and the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Schema shape, Relationships), which repeats it as "as today". The code is `ProjectStore.remove` in `server/store/projects.ts`, which only drops the project's row.

Decision: removing a project never touches the folder on disk. Its sessions and features stay in the local store until the person deletes them, and nothing cascades from the project to them.

Why: the specs state the keep rule without a reason beyond "remove a project from Sennit without touching the folder; its session history stays in the store until deleted" (part 1) and "as today" (SQLite store). Consequence, derived: a person who removes a project does not lose its conversations or feature work, and Sennit never deletes a folder it does not own.
