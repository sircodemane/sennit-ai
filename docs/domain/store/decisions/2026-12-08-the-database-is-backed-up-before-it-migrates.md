---
status: active
decided-by: user
summary: Schema changes are numbered migrations that run at start, and the database is backed up first when it already holds data.
terms: Migration, Database backup, Database
---

# The database is backed up before it migrates

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Migrations). The backup rule is marked there as the spec author's call, approved with the spec. The code is `server/db/migrations.ts`.

Decision: the database changes shape only through numbered migrations, run in order when Sennit starts, each as one all-or-nothing change. Before running any on a database that already holds data, Sennit writes a consistent copy beside it and keeps only the most recent one or two.

Why: the spec's anti-goal is losing or corrupting any of the person's sessions, conversations or features, since the user runs Sennit as their main screen every day. It states the rule without a separate reason beyond that. Numbered migrations let the later parallel-workstreams work add its tables as a new step instead of a rewrite. Consequence, derived: a bad migration costs the person a restore from the copy, not their history.
