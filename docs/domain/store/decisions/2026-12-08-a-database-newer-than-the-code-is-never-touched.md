---
status: active
decided-by: user
summary: A Sennit that finds a database written by a newer version refuses to start and leaves it unchanged.
terms: Database, Migration
---

# A database newer than the code is never touched

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Migrations, "A database newer than the code"), which gives no separate reason for it. The code is `DbTooNewError` in `server/db/migrations.ts`.

Decision: when the database's version is higher than the newest migration this Sennit knows, Sennit refuses to start, says which version it found and which it supports, and changes nothing in the database.

Why: the spec states only the rule. Consequence, derived: an older build cannot read or rewrite a shape it does not understand, so running an old build against a newer database cannot corrupt it. The trade-off is that going back to an older version is not possible without restoring a backup.
