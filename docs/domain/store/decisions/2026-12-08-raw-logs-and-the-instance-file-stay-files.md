---
status: active
decided-by: user
summary: Raw logs and the instance file stay as files beside the database, because nothing queries the first and the second must work without opening the database.
terms: Raw log, Instance file, Database
---

# Raw logs and the instance file stay files

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Approaches, "What stays a file, and why"). The code is `server/store/session-log.ts` and `server/instance.ts`.

Decision: each session's raw log (capped and rotated) and the instance file are not put in the database. Deleting a session removes its raw logs and its database rows.

Why, as the spec gives it: the raw log is a debug dump that nothing queries, so a database row buys nothing. The instance file is how a second launch finds the running Sennit, which is a lock file's job and has to work without opening the database. The spec also states that Sennit stays at one instance per machine, with no shared or remote database.
