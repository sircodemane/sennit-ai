---
status: active
decided-by: user
summary: A person upgrading has their old JSON store imported in full, once, and Sennit never deletes, moves or changes the old files.
terms: Import, Local store, Database
---

# The old JSON store is imported once and never touched

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Goals and § Importing the existing store). Several details there are marked as the spec author's calls from the builder check, approved with the spec. The code is `server/db/import-legacy.ts`.

Decision: on the first start with an empty database and an old layout present, Sennit imports everything the old layout holds, in one all-or-nothing step, and records that it did. A single bad item (a corrupt event line, a session with no readable info, an unreadable feature folder) is skipped and reported, and anything wrong with settings, the project list or the disk aborts the import with the database removed so the next start tries again. The old files are never deleted, moved or changed, and after the import they are never read again. Removing them is the person's job.

Why, as the spec gives it: the user runs Sennit daily, so losing or half-moving their sessions, conversations or features is the anti-goal, and untouched old files stay their backup. Skipping a single item rather than aborting is the author's call, on the reasoning that an install that works today cannot have been broken by one item. Trade-off the spec accepts: old files stay on disk until the person removes them.
