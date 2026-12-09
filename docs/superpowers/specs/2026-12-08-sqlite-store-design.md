# Sennit's store moves to SQLite (design)

Status: brainstormed with the user on 2026-12-08. First of three projects that prepare Sennit for parallel workstreams. Builds on `2026-12-06-sennit-part1-foundation-design.md` ("Local store") and `2026-12-08-sennit-part2-workflow-slice-design.md` ("Local store"). Read both store sections first.

## Intent

A peer's tool for Codex (Codices) keeps all of its state (settings, projects, workstreams, ADRs, task manifests and a message stream between workstreams) in one SQLite database, with migrations for schema changes. The user wants Sennit on the same footing before building parallel workstreams. The reason is what comes after: workstreams that talk to each other, flag likely merge conflicts before they happen, and announce plan changes mid-stream so the others can decide whether they're affected. That needs one shared, queryable source of truth whose shape can change safely over time.

The three projects, in the order the user agreed:

1. **This one:** move the store to SQLite. No change in behaviour.
2. A clone per workstream instead of a worktree (replaces `server/workflow/git.ts` worktree creation and `worktree-include.ts`).
3. Parallel workstreams with communication (message stream, conflict flagging, plan-change notices). Its tables arrive as its own migrations.

## Goals

- One database, `~/.sennit/sennit.db` (under `SENNIT_HOME` when set), holds settings, projects, session info, conversation events, features, spec versions, tasks and reviews.
- Schema changes are numbered migrations that run on start. Adding project 3's tables later is a new migration, not a rewrite.
- A person upgrading keeps everything: on first start the existing JSON/JSONL store is imported in full.
- Saving a feature and its tasks is atomic (today they are two separate file writes).

## Non-goals

- Any change a person can see in the UI or the HTTP/WebSocket API, beyond a one-time import notice if the builder wants one.
- Agents reading the database. Agents keep reaching Sennit's data only through the tools Sennit hosts (part 2 design, approach A), so they get only the actions Sennit allows. Whether agents get read access to query, for project 3, is decided then.
- Tables for ADRs, messages or workstreams. Project 3 designs them.
- More than one Sennit process using the database, or a shared/remote database. Still one instance per machine.
- Moving the worktrees folder. Project 2 replaces worktrees.

## Anti-goals

- Losing or corrupting any of the user's existing sessions, conversations or features. The user runs Sennit as their main screen every day.
- A failed import or migration that leaves Sennit half-moved, or forces anyone to hand-edit files.
- A visible slowdown while sessions stream.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Everything in SQLite except the raw debug log and `server.json` | One source of truth; project 3 can query conversations ("what did stream B's reviewer say about `auth/`"). Costs the largest import (conversation logs) and puts the busiest writer, event appends, on the database. SQLite in WAL mode handles both. |
| B | Only structured state in SQLite; `events.jsonl` stays as files | Smaller change; `session-log.ts` untouched. But two storage systems remain, and project 3 would have to search files or move conversations then anyway. |

The user chose **A**.

What stays a file, and why:

- **`sessions/<id>/raw.jsonl`** (and `raw.1.jsonl`): a capped, rotated debug dump of raw frames that nothing queries. Unchanged.
- **`server.json`**: a second `sennit` launch reads it to find the running instance. That's a lock file's job and must work without opening the database.
- **Worktrees** under `~/.sennit/worktrees/`: they're git checkouts, not data.

## Decisions

### Engine

Node's built-in `node:sqlite` (`DatabaseSync`), the user's agreement to my proposal. No dependency, no native build. Confirmed working on the dev machine (Node 26.13.1, SQLite 3.54.1) with no experimental warning. `package.json` says `node >= 22.18`; the builder checks `node:sqlite` is usable without a flag and without a warning at the minimum version, and raises the minimum if not.

It is synchronous. Writes are small and local, so that's fine for this server (my call). The builder decides whether store methods stay `async` to keep callers unchanged.

Connection settings (my call): `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, a `busy_timeout`. The database file gets the private file mode, as Sennit's files do today (`PRIVATE_FILE`).

### Schema shape

Rule for each table (my call): **real columns for identity, relationships and anything filtered, sorted or joined on; a JSON text column for the rest of the record.** The app's types (`Feature`, `Task`, `SessionMeta`, `Settings`, …) stay as they are; the store maps rows to them. That keeps this project free of behaviour changes, and nested shapes like `Feature.live` or `Task.sessions` can be promoted to columns by a later migration when something needs to query them.

What the tables must cover (the builder names them and picks exact columns):

| Data | Today | Notes |
|---|---|---|
| Settings | `settings.json` | One document. Keep `validateSettings` (lenient on load, strict on save) exactly as today; only where it's stored changes. |
| Projects | `projects.json` (array) | Keep list order (it is the sidebar order); e.g. a position column. |
| Session info | `sessions/<id>/meta.json` | Columns at least for id, project id, created/last active, and the workflow tag (feature id, task id, role) so project 3 can join sessions to features. |
| Conversation events | `sessions/<id>/events.jsonl` | One row per event: session id, `seq`, `at`, event JSON. Primary key (session id, seq). |
| Features | `feature.json` | Columns at least for id, project id, slug, phase, created/updated. |
| Starting text | `start.md` | Per feature. |
| Spec versions | `spec.md` + `spec.<n>.md` | One row per version: feature id, version number, markdown. Latest = highest version (matches `Feature.specVersion`). |
| Tasks | `tasks.json` | One row per task: feature id, task id, order, status, rest as JSON. |
| Reviews | `reviews/<task>-<pass>-<round>.json` | One row per review: feature id, task id, pass, round, record JSON. `ReviewSummary.file` today holds the file name and is used to fetch a review; the builder keeps that working (the field can keep the same string as a key, or change to an id, provided the web client is updated with it). |

Relationships: tasks, spec versions, reviews and starting text belong to a feature and are deleted with it. Removing a **project** from Sennit keeps its sessions and features, as today, so there is no cascade from projects. Deleting a session removes its rows and its raw log files (`raw*.jsonl`) only. Old-layout files (`meta.json`, `events.jsonl`, a feature's old folder) are never deleted by Sennit, so normal use never eats into the import backup (my call, from the builder check); an emptied folder may be removed.

### Writes

- **Feature + tasks save in one transaction.** `FeatureStore.save(feature, tasks)` today writes two files; now it either fully lands or doesn't.
- **Event appends** are one insert each, in order. Today a failed events write fails the session (`onError(err, 'events')`); the same failure path is kept for a failed insert. The truncated-last-line repair in `SessionLog.open` goes away.
- **Session meta writes** are single-row updates. The serialisation in `sessions/manager.ts` ("meta.json writes, one at a time") stays only if it's still needed.
- The atomic-file helpers (`json-file.ts`) stay only for whatever files remain.

### Migrations

- Numbered migrations, kept in TypeScript modules (SQL strings) so the build doesn't need to copy files (my call; `scripts/copy-prompts.ts` shows the alternative).
- The schema version is the database's own `PRAGMA user_version`. On start, Sennit runs each pending migration in order, each in its own transaction, bumping `user_version` inside it.
- **Backup before migrating** (my call): before running migrations on a database that already has data, Sennit writes a consistent copy with `VACUUM INTO` to `sennit.db.bak-v<old version>`, keeping only the most recent one or two (builder's choice).
- **A database newer than the code** (a downgrade): Sennit refuses to start and says which version it found and which it supports. It never changes that database.
- Migration 1 is the whole schema above. The import (below) is not a migration; it runs once, after migrations, on an empty database.

### Importing the existing store

On start, if the database was just created (no rows yet, no "imported" marker) and the old layout exists in the home folder:

1. Read everything the old layout holds: `settings.json`, `projects.json`, each `sessions/<id>/meta.json` + `events.jsonl`, each `projects/<pid>/features/<fid>/` (feature, tasks, start text, every spec version, every review).
2. Write it all in **one transaction**, then set an "imported" marker (a row in a small key/value table, with the time).
3. **Skip and report anything tied to one item; abort only on I/O or database errors** (my call, from the builder check). Item-level skips: a corrupt event line (as `parseLines` does today); a session whose `meta.json` is missing or invalid (as `manager.load` skips it today); an unreadable feature folder (as `FeatureStore.loadAll` does); a review file with corrupt JSON; a duplicate `seq` within one session (keep the first). Two cases abort, because today's build already refuses to start on them, so a working install can't have them: `settings.json` failing even lenient validation, and invalid JSON in `projects.json`. The abort message names the file. The import prints a summary to the console: how many of each were imported and what was skipped, with paths.
   - **Spec files out of step** (a crash between `saveSpec` and `save` leaves `spec.md` holding version N+1 while `specVersion` is still N and `spec.N.md` exists): numbered files map to their own numbers; `spec.md` maps to `specVersion`, unless that number already came from a numbered file, in which case it becomes `specVersion + 1` and the imported feature's `specVersion` is raised to match (my call). No version is lost.
4. **Never delete, move or change the old files.** They stay as the person's backup. After the marker is set Sennit never reads them again, even if they're still there. Removing them is the person's job; the summary says they can.
5. If the import fails (anything that isn't a per-item skip in step 3), the transaction rolls back, the new database file is removed, and Sennit exits with the error. The old files are untouched, so the next start tries again.

A brand-new install with no old files just starts with defaults (`defaultSettings()`), as today.

Raw logs need no import: `raw.jsonl` stays where it is.

### Ownership

One module (e.g. `server/db/`) owns opening the database, the connection settings, migrations, backup and import. The existing store classes (`ProjectStore`, `SessionLog`, `FeatureStore`, the settings load/save) keep their roles and roughly their interfaces, backed by the database instead of files. `app.ts` opens the database once and hands it to them. How far each interface changes is the builder's call; the aim is that `sessions/manager.ts`, `workflow/runner.ts` and the routes change as little as possible.

## Safety while building

The user's live Sennit uses `~/.sennit`. All development and tests use scratch `SENNIT_HOME` folders. The user's first run of the new build is what imports their real store; the plan ends with a step where the user does that themselves.

**Going back to an old build** (the user's choice, 2026-12-08): accepted as a loss, with no detection and no export. The old build reads JSON frozen at import time, and anything done in it is ignored on the next upgrade. The cutover step warns about this; the user is Sennit's only user today and accepts the risk.

**Import check** (my call, from the builder check): a CLI command, e.g. `sennit import-check [<home>]`, runs the import from a home folder into a temporary database, prints the summary and exits. It reads the old files only, writes nothing in that folder, and starts no server, sessions or workflow runner, so it is safe to run against the real `~/.sennit` directly. Running the full app on a copy is not the dry run: feature records hold absolute worktree paths and session folders point at real repos, so resuming anything there would run real agents on real code.

## Testing

- The migration runner: fresh database to latest; an older database moves up a version (with a test migration); the backup is written; a database newer than the code refuses to start untouched.
- The import, against fixture folders in today's layout: everything round-trips (settings, project order, session meta, events in order, features with every spec version, tasks, reviews); a corrupt event line and an unreadable feature folder are skipped and reported; a failure mid-import leaves no database and the old files unchanged; a second start doesn't import again.
- The existing store tests move over to the database (temp-file or in-memory databases), keeping their cases. Feature + tasks save is atomic (a failing write leaves the old feature and tasks).
- The fake-Claude end-to-end workflow tests pass unchanged; they are the check that behaviour didn't move.
- A rough performance check: appending events at a realistic streaming rate doesn't block the server noticeably (builder sets the bar).

## Left to the builder

Table and column names; which fields become columns beyond the minimums above; whether store methods stay async; the backup retention count; the import summary's wording and whether the UI mentions the import; the performance bar; how `ReviewSummary.file` is carried over.
