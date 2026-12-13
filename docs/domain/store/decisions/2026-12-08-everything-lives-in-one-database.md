---
status: active
decided-by: user
summary: Settings, projects, sessions, conversations, features and their artifacts live in one database, not in loose files.
terms: Database, Local store, Artifact, Settings, Project
---

# Everything lives in one database

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Intent and § Approaches). It replaces the loose JSON files described in the part 1 spec's § Local store and the part 2 spec's § Local store. The code is `server/db/`.

Decision: one database file in Sennit home holds settings, projects (in their list order), session info, every conversation event, features, spec versions, tasks and reviews. Saving a feature and its tasks lands as one change or not at all. Only the raw logs and the instance file stay files.

Why, as the spec gives it: the user wanted Sennit on the same footing as a peer's tool before building parallel workstreams that talk to each other, flag likely merge conflicts and announce plan changes. That needs one shared, queryable source of truth whose shape can change safely. The user chose this over keeping only structured state in the database with conversations still in files. That smaller change would have left two storage systems, and the later work would have had to search files or move conversations then anyway. Trade-off the spec names: the largest import (the conversation logs) and the busiest writer, event appends, now sits on the database.
