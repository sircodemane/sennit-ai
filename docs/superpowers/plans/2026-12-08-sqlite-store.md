# SQLite store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Sennit's store (settings, projects, session info, conversation events, features, specs, tasks, reviews) from JSON/JSONL files into one SQLite database with migrations, importing the existing files once, with no change in behaviour.

**Architecture:** A new `server/db/` module opens `<home>/sennit.db` with `node:sqlite`, runs numbered migrations (`PRAGMA user_version`), and imports the old layout once. The existing store classes (`ProjectStore`, `SessionLog`, `FeatureStore`, settings load/save) keep their roles and close to their current interfaces but take a database handle. `createSennit` opens the database and closes it on shutdown. The raw debug log and `server.json` stay files.

**Tech Stack:** Node `node:sqlite` (`DatabaseSync`), TypeScript run directly by Node, vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-sqlite-store-design.md`

## Global Constraints

- No new npm dependencies. Use `node:sqlite` only.
- No change visible in the UI or the HTTP/WebSocket API. Shared types (`shared/types.ts`, `shared/workflow.ts`) don't change. `ReviewSummary.file` keeps its current value (`${taskId}-${pass}-${round}.json`, set in `machine.ts`); it is only a label.
- Database file: `path.join(home, 'sennit.db')`. Connection pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`. On POSIX, chmod the file to `PRIVATE_FILE` (0o600).
- Every entity row stores the full object as JSON in `doc` (or `event` / `record`). The other columns are copies the store writes on every write; reads build objects from the JSON only.
- **Never use `INSERT OR REPLACE` on a row that has children** (`sessions`, `features`). REPLACE deletes the row first, and `ON DELETE CASCADE` would wipe its events, specs, tasks and reviews. Use `INSERT … ON CONFLICT(id) DO UPDATE SET …` or `UPDATE`.
- The importer never deletes, moves or changes files in the old layout. After import, Sennit never reads them. Deleting a session removes only `raw.jsonl` / `raw.1.jsonl`, then removes its folder only if it's empty. Deleting a feature never touches its old folder.
- Tests use scratch homes (`tmpHome()` in `test/helpers.ts`), never `~/.sennit`. Close every database before a test removes its temp folder: Windows can't delete an open database file.
- Run vitest from `D:/projects/sennit` (upper-case drive); single-file runs fail from a lower-case `d:` cwd.

## Review Focus

1. **A crash or kill mid-write:** a feature and its tasks are either both saved or both unchanged. Pinned in Task 4 (`save is atomic`).
2. **An old-layout session whose `events.jsonl` has a duplicate `seq` or a torn last line:** imported anyway, first copy kept, reported. Pinned in Task 5.
3. **Starting the new build twice in a row:** the second start doesn't import again, even though the old files are still there. Pinned in Task 5 (`imports once`).
4. **A database file from a newer Sennit:** refuses to start, file byte-identical afterwards. Pinned in Task 1.
5. **Deleting a session or feature after import:** old `meta.json`/`events.jsonl`/feature folder still on disk. Pinned in Tasks 3 and 4.

---

## File structure

| File | Responsibility |
|---|---|
| `server/db/db.ts` (new) | `openDb`, `dbFile`, `transaction`, meta key/value helpers |
| `server/db/migrations.ts` (new) | `MIGRATIONS` (migration 1 = schema), `migrate` (version check, backup, run) |
| `server/db/import-legacy.ts` (new) | read the old layout, write it in one transaction, summary, `ensureImported` |
| `server/store/settings.ts` | settings load/save against the `settings` table |
| `server/store/projects.ts` | `ProjectStore` against the `projects` table |
| `server/store/session-log.ts` | `SessionLog`: meta in `sessions`, events in `events`, raw log still a file |
| `server/workflow/store.ts` | `FeatureStore` against `features`, `specs`, `tasks`, `reviews` |
| `server/app.ts` | open/migrate/import on start, pass `db` to stores, close on shutdown |
| `server/sessions/manager.ts`, `server/workflow/runner.ts` | take `db` in their deps |
| `server/cli.ts` | `sennit import-check [<home>]` |
| `test/db.ts` (new) | `openTestDb()` test helper |
| `server/store/json-file.ts` | keeps `readJson` (importer); `writeJsonAtomic` removed if unused (Task 7) |

## Schema (migration 1)

Tasks 2–5 all rely on these names. `SCHEMA_V1` in `server/db/migrations.ts` holds exactly this:

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), doc TEXT NOT NULL) STRICT;
CREATE TABLE projects (id TEXT PRIMARY KEY, position INTEGER NOT NULL, doc TEXT NOT NULL) STRICT;
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at TEXT NOT NULL, last_active_at TEXT NOT NULL,
  feature_id TEXT, task_id TEXT, role TEXT, doc TEXT NOT NULL
) STRICT;
CREATE INDEX sessions_feature ON sessions (feature_id);
CREATE TABLE events (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE features (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, slug TEXT NOT NULL, phase TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, start_text TEXT NOT NULL DEFAULT '', doc TEXT NOT NULL
) STRICT;
CREATE TABLE specs (
  feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  version INTEGER NOT NULL, markdown TEXT NOT NULL,
  PRIMARY KEY (feature_id, version)
) STRICT;
CREATE TABLE tasks (
  feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  id TEXT NOT NULL, position INTEGER NOT NULL, status TEXT NOT NULL, doc TEXT NOT NULL,
  PRIMARY KEY (feature_id, id)
) STRICT;
CREATE TABLE reviews (
  feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  task_id TEXT NOT NULL, pass INTEGER NOT NULL, round INTEGER NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (feature_id, task_id, pass, round)
) STRICT;
```

`reviews` has no foreign key to `tasks` on purpose: `FeatureStore.save` replaces a feature's task rows, and reviews must survive that. `sessions.project_id` and `features.project_id` have no foreign key, because removing a project keeps its sessions and features. `tasks.position` is the task's index in the saved array (the array order is what `tasks.json` kept); `Task.order` stays inside `doc`.

---

### Task 1: Database module and migrations

**Files:**
- Create: `server/db/db.ts`, `server/db/migrations.ts`, `test/db.ts`
- Test: `server/db/db.test.ts`, `server/db/migrations.test.ts`
- Modify: `package.json` (`engines.node`, only if needed: Step 1)

**Interfaces:**
- Produces (`server/db/db.ts`):
  - `type Db = DatabaseSync` (re-exported from `node:sqlite`)
  - `dbFile(home: string): string`
  - `openDb(file: string): Db`. Applies the Global Constraints pragmas; `':memory:'` allowed (skips chmod).
  - `transaction<T>(db: Db, fn: () => T): T`. `BEGIN IMMEDIATE` … `COMMIT`, `ROLLBACK` and rethrow on error. If `db.isTransaction` is already true, it just runs `fn` (so row helpers can be called from inside the importer's transaction).
  - `getMeta(db: Db, key: string): string | undefined`, `setMeta(db: Db, key: string, value: string): void`
- Produces (`server/db/migrations.ts`):
  - `MIGRATIONS: readonly string[]` (index 0 = version 1 = `SCHEMA_V1` above)
  - `class DbTooNewError extends Error`
  - `migrate(db: Db, file: string | null, migrations: readonly string[] = MIGRATIONS): { from: number; to: number; backup?: string }`
  - `openStore(home: string): Db`. Creates `home` (mode `PRIVATE_DIR`), calls `openDb(dbFile(home))` and `migrate`, closes the db and rethrows if `migrate` throws.
- Produces (`test/db.ts`): `openTestDb(): Db` (`:memory:`, migrated).

- [ ] **Step 1: Check the Node floor.** In Node's `node:sqlite` docs, find the first version where `DatabaseSync` loads without a flag and without an ExperimentalWarning, and where `isTransaction` exists. If `package.json` `engines.node` (`>=22.18`) is lower, raise it to that version. Record the version found in the commit message.

- [ ] **Step 2: Write the failing tests** in `server/db/migrations.test.ts` (temp homes via `tmpHome()`):
  - `fresh database migrates to the latest version`: `openStore(home)` → `PRAGMA user_version` equals `MIGRATIONS.length`; all tables in the schema exist; no `sennit.db.bak-*` file.
  - `upgrades an older database and backs it up first`: migrate with `[SCHEMA_V1]`, insert a `meta` row, close; reopen and `migrate(db, file, [SCHEMA_V1, 'CREATE TABLE extra (x TEXT) STRICT;'])` → returns `{ from: 1, to: 2, backup: '<file>.bak-v1' }`; the backup opens, has `user_version` 1 and the `meta` row.
  - `keeps only the two newest backups`: upgrade v1→v2→v3→v4 with test migrations → only `.bak-v2` and `.bak-v3` remain.
  - `a failed migration rolls back and leaves the version`: second migration `'CREATE TABLE broken ('` → `migrate` throws; `user_version` still 1.
  - `refuses a database newer than the code`: set `PRAGMA user_version = 99`, close, record the file bytes; `openStore(home)` throws `DbTooNewError` with a message containing `99` and `${MIGRATIONS.length}`; the file is byte-identical afterwards.
  In `server/db/db.test.ts`: `transaction commits`, `transaction rolls back on throw`, `nested transaction runs inside the outer one` (outer throws after inner → both rolled back), `meta get/set`, `pragmas applied` (`journal_mode` = `wal` on a file db, `foreign_keys` = 1).

- [ ] **Step 3: Run to see them fail.** `npx vitest run server/db` → FAIL, modules missing.

- [ ] **Step 4: Implement `server/db/db.ts` and `server/db/migrations.ts`.**
  `migrate`:
  - Read `user_version`. If it's greater than `migrations.length`, throw `DbTooNewError`: `` `${file} was written by a newer Sennit (database version ${v}); this Sennit supports up to version ${migrations.length}. Update Sennit to use it.` ``
  - If `0 < v < migrations.length` and `file` isn't null, run `VACUUM INTO '<file>.bak-v<v>'` (remove an existing file of that name first), then delete all but the two highest-numbered `sennit.db.bak-v*` files.
  - Run each pending migration in `transaction`. Inside it, re-read `user_version`, skip if already applied (a second Sennit raced us), `exec` the SQL, then `PRAGMA user_version = <n>`.

- [ ] **Step 5: Run the tests.** `npx vitest run server/db` → PASS.

- [ ] **Step 6: Commit.** `git add server/db test/db.ts package.json && git commit -m "feat(db): open the SQLite store and run migrations"`

---

### Task 2: Settings and projects in the database

**Files:**
- Modify: `server/store/settings.ts`, `server/store/projects.ts`, `server/app.ts`, `server/sessions/manager.ts` (default `settingsWriter`), `test/http-harness.ts` if it builds stores itself
- Test: `server/store/settings.test.ts`, `server/store/projects.test.ts`, `server/app.settings-writes.test.ts`, `server/app.test.ts`

**Interfaces:**
- Consumes: `Db`, `openStore`, `dbFile`, `transaction` (Task 1).
- Produces:
  - `loadSettings(db: Db): Settings`: same default-merging as today; a missing row gives the defaults.
  - `saveSettings(db: Db, s: Settings): void`: upsert row `id = 1`.
  - `settingsWriter(db: Db, current: () => Settings): () => Promise<void>`: same queue semantics as today.
  - `ProjectStore.load(db: Db): ProjectStore` (sync is fine; callers may still `await`). `add`, `rename`, `remove` keep their signatures. `save()` rewrites all rows in one `transaction` (delete all, insert with `position` = array index).
  - `writeProjectRows(db: Db, projects: ProjectInfo[]): void` (exported; the importer uses it).
  - `SessionManagerDeps.db: Db` (new, required). `createSennit` opens the store with `openStore(home)` at the point where `loadSettings` runs today, passes `db` down, and closes it as the last step of `shutdown()` (after `server.close()`), and on the failure path. The invalid-settings error now says `` `The settings stored in ${dbFile(home)} are not valid: …` ``.

- [ ] **Step 1: Port the tests.** In `settings.test.ts` and `projects.test.ts`, replace temp-home file setups with `openTestDb()`, keeping every case. Add:
  - `settings round-trip through the database`: `saveSettings(db, s)`, then `loadSettings(db)` deep-equals `s`.
  - `missing settings row gives defaults`.
  - `project order survives reload`: add A, B, C, remove B, add D → `ProjectStore.load(db).list()` ids are `[A, C, D]`.
  - In `app.test.ts`: `createSennit writes sennit.db and no settings.json` (after a settings change, `<home>/sennit.db` exists and `<home>/settings.json` doesn't).

- [ ] **Step 2: Run to see them fail.** `npx vitest run server/store/settings.test.ts server/store/projects.test.ts server/app.test.ts` → FAIL.

- [ ] **Step 3: Implement.** Change `settings.ts` and `projects.ts` to the interfaces above, then thread `db` through `app.ts` and `manager.ts`. `validateSettings` doesn't change.

- [ ] **Step 4: Run the whole suite and typecheck.** `npx vitest run` and `npm run typecheck` → all PASS. Session and feature stores are still file-based at this point, and that's fine.

- [ ] **Step 5: Commit.** `git commit -am "feat(store): keep settings and projects in the database"` (add any new files).

---

### Task 3: Sessions and conversation events in the database

**Files:**
- Modify: `server/store/session-log.ts`, `server/sessions/manager.ts`
- Test: `server/store/session-log.test.ts`, `server/sessions/manager.test.ts`

**Interfaces:**
- Consumes: `Db`, `transaction` (Task 1); `SessionManagerDeps.db` (Task 2).
- Produces:
  - `SessionLog.create(db: Db, home: string, meta: SessionMeta, opts?: SessionLogOptions): Promise<SessionLog>`: inserts the `sessions` row and creates `sessionDir(home, id)` for the raw log.
  - `SessionLog.open(db: Db, home: string, id: string, opts?): Promise<SessionLog>`: throws `` `Session ${id} is not in the store` `` if there's no row; `lastSeq` = `MAX(seq)` or 0. Creates the raw-log folder if it's missing.
  - `SessionLog.listIds(db: Db): string[]` (ordered by `created_at`).
  - `append(event): EventEnvelope`: one `INSERT` into `events`. On a database error it reports through `onError(err, 'events')` once (the existing `failEvents` path) and throws, so `manager.record` handles it as it does today.
  - `readAll(): Promise<EventEnvelope[]>`: `ORDER BY seq`.
  - `saveMeta(patch)`: `UPDATE sessions` (`doc` plus copied columns: `last_active_at`, `feature_id`/`task_id`/`role` from `meta.workflow`).
  - `raw()`, rotation and `RAW_LOG_CAP_BYTES` don't change.
  - `close()` ends the raw stream only; it never closes `db`.
  - `delete()`: `DELETE FROM sessions WHERE id = ?` (events cascade), remove `raw.jsonl` and `raw.1.jsonl`, then `fs.rmdir` the folder, ignoring `ENOTEMPTY`/`ENOENT`.
  - Exported row helpers for the importer: `insertSessionRow(db: Db, meta: SessionMeta): void`, `insertEventRows(db: Db, sessionId: string, events: EventEnvelope[]): void`.
  - The truncated-line repair and `parseLines` move to the importer (Task 5); `session-log.ts` no longer reads `events.jsonl` or `meta.json`.

- [ ] **Step 1: Port the tests** to `openTestDb()` plus a temp home for raw logs, keeping existing cases except the ones about repairing `events.jsonl` (they move to Task 5's importer tests). Add:
  - `events survive reopen in order`: append 3, close, `open` → `readAll` seqs `[1,2,3]`, `lastSeq` 3, next append gets seq 4.
  - `a failed insert reports once and throws`: drop the `events` table under the log (`db.exec('DROP TABLE events')`), then `append` twice → both throw, `onError` called once with source `'events'`.
  - `delete keeps old-layout files`: write `meta.json` and `events.jsonl` into the session folder by hand, plus a raw log; `delete()` → row gone, events gone, `raw.jsonl` gone, `meta.json` and `events.jsonl` still there.
  - `delete removes an emptied folder`.
  - `meta columns follow the doc`: `saveMeta({ workflow: { featureId: 'f', role: …, kind: … } })` → `SELECT feature_id FROM sessions` is `'f'`.
  - `append keeps up with streaming`: 5,000 appends to a file database (WAL) finish in under 2 s. Report the measured time in the task's report.

- [ ] **Step 2: Run to see them fail.** `npx vitest run server/store/session-log.test.ts` → FAIL.

- [ ] **Step 3: Implement.** Update `session-log.ts`, then `manager.ts` (`load`, `create`) to call the new signatures with `this.deps.db`. Leave the manager's `metaWrite` queue in place: it keeps meta writes ordered, and it's harmless.

- [ ] **Step 4: Run the whole suite and typecheck.** `npx vitest run` and `npm run typecheck` → PASS, including `test/e2e.test.ts`.

- [ ] **Step 5: Commit.** `git commit -am "feat(store): keep sessions and conversation events in the database"`

---

### Task 4: Features, specs, tasks and reviews in the database

**Files:**
- Modify: `server/workflow/store.ts`, `server/workflow/runner.ts`, `server/app.ts` (pass `db` to the runner)
- Test: `server/workflow/store.test.ts`, `server/workflow/runner.test.ts`

**Interfaces:**
- Consumes: `Db`, `transaction` (Task 1).
- Produces:
  - `new FeatureStore(db: Db)`. Method names and return types don't change: `loadAll`, `create`, `save`, `saveSpec`, `readSpec`, `readStart`, `writeReview`, `readReviews`, `remove`.
  - `RunnerDeps.db: Db` (new, required). `WorkflowRunner` builds `new FeatureStore(deps.db)`.
  - `loadAll()`: every feature, with tasks `ORDER BY position`.
  - `create(feature, startText)`: inserts the feature with `start_text`, no tasks.
  - `save(feature, tasks)`: one `transaction`. Upsert the feature (`ON CONFLICT(id) DO UPDATE` of `slug, phase, updated_at, doc`; never touches `start_text`), `DELETE FROM tasks WHERE feature_id`, insert tasks with `position` = index.
  - `saveSpec(feature, markdown)`: inserts version `feature.specVersion + 1` and returns that number. It doesn't change `feature`; callers already set `specVersion` from the return value.
  - `readSpec(feature, version = feature.specVersion)`: the markdown, or `undefined`.
  - `writeReview(feature, taskId, review)`: insert, returning `` `${taskId}-${review.pass}-${review.round}.json` `` as today.
  - `readReviews`: sorted by pass, then round.
  - `remove(feature)`: `DELETE FROM features WHERE id` (children cascade). Doesn't touch any folder.
  - Exported row helpers for the importer: `writeFeatureRows(db: Db, feature: Feature, tasks: Task[], startText?: string): void` (insert-or-update; sets `start_text` only when `startText` is given), `insertSpecRow(db: Db, featureId: string, version: number, markdown: string): void`, `insertReviewRow(db: Db, featureId: string, taskId: string, review: ReviewRecord): void`.
  - The `slugify` export doesn't change.

- [ ] **Step 1: Port the tests** to `openTestDb()`, keeping every case. Add:
  - `save is atomic`: save feature v1 with tasks [a, b]; add a trigger `CREATE TEMP TRIGGER boom BEFORE INSERT ON tasks WHEN NEW.id = 'c' BEGIN SELECT RAISE(ABORT, 'boom'); END`; `save(featureV2, [a, c])` rejects; `loadAll()` still returns feature v1 with tasks [a, b].
  - `save keeps the starting text and specs`: create with start text `'hello'`, `saveSpec`, `save` again → `readStart` is `'hello'`, `readSpec` returns the spec.
  - `remove cascades and keeps old folders`: create `projects/<pid>/features/<fid>/feature.json` by hand in a temp home, store a feature with that id plus spec, tasks and review, `remove` → no rows in `specs`/`tasks`/`reviews` for it; the hand-made folder still exists.
  - `reviews survive a task save`: `writeReview`, then `save` with the same tasks → `readReviews` still returns it.

- [ ] **Step 2: Run to see them fail.** `npx vitest run server/workflow/store.test.ts` → FAIL.

- [ ] **Step 3: Implement**, then pass `db` into `WorkflowRunner.load` from `app.ts` and from the runner tests.

- [ ] **Step 4: Run the whole suite and typecheck.** `npx vitest run` and `npm run typecheck` → PASS, including `test/e2e-workflow.test.ts`.

- [ ] **Step 5: Commit.** `git commit -am "feat(store): keep features, specs, tasks and reviews in the database"`

---

### Task 5: Import the old layout once

**Files:**
- Create: `server/db/import-legacy.ts`, `test/legacy-fixture.ts` (writes an old-layout home)
- Modify: `server/app.ts`
- Test: `server/db/import-legacy.test.ts`, `server/app.test.ts`

**Interfaces:**
- Consumes: row helpers from Tasks 2–4 (`saveSettings`, `writeProjectRows`, `insertSessionRow`, `insertEventRows`, `writeFeatureRows`, `insertSpecRow`, `insertReviewRow`); `validateSettings`, `defaultSettings`; `readJson`; `transaction`, `getMeta`, `setMeta`, `dbFile`.
- Produces:
  - `type ImportSummary = { settings: boolean; projects: number; sessions: number; events: number; features: number; specs: number; tasks: number; reviews: number; skipped: { path: string; reason: string }[] }`
  - `class ImportAbort extends Error` (names the file)
  - `importLegacy(db: Db, home: string): Promise<ImportSummary>`: reads everything asynchronously first, then writes it all in one `transaction` and sets meta `imported_at` (ISO time) inside the same transaction. If `imported_at` is already set when the transaction starts, it writes nothing and returns an empty summary.
  - `formatImportSummary(s: ImportSummary, home: string): string`: counts, each skipped path with its reason, and a closing line saying the old files were left untouched and can be deleted once you're happy.
  - `ensureImported(db: Db, home: string, log: (line: string) => void = console.log): Promise<ImportSummary | null>`: `null` when `imported_at` is set. Otherwise it runs `importLegacy`, and logs the summary only if anything was found.
  - `test/legacy-fixture.ts`: `writeLegacyHome(home: string, opts?): Promise<LegacyFixture>` writes a realistic old layout (settings, 2 projects, 2 sessions with events, 1 feature with `start.md`, `spec.md` + `spec.1.md`, `tasks.json`, 2 review files) and returns what it wrote, for comparison.

Mapping and leniency (from the spec):
- `settings.json`: parse failure, or failing `validateSettings(merged, { lenient: true })` → `ImportAbort`. A missing file → defaults, `settings: false`.
- `projects.json`: invalid JSON → `ImportAbort`. Missing → none.
- `sessions/<id>/`: a missing or invalid `meta.json` → skip the session. `events.jsonl`: skip blank lines; skip and report corrupt lines (one `skipped` entry per session, with the count); keep the first of a duplicate `seq` (reported the same way). Sessions are inserted before their events.
- `projects/<pid>/features/<fid>/`: an unreadable `feature.json` or `tasks.json` → skip the feature. A missing `start.md` → `''`.
- Specs: `spec.<n>.md` → version `n`. `spec.md` → `feature.specVersion`, unless a numbered file already supplied that version; then it becomes `specVersion + 1`, and the imported feature's `specVersion` is set to that.
- `reviews/<task>-<pass>-<round>.json`: corrupt JSON → skip that review. Use the same file-name filter as today's `readReviews`.
- Never write, rename or delete anything under `home` except `sennit.db*`.

`createSennit` change: right after `openStore(home)`, `await ensureImported(db, home)`. On an error: close the db, delete `sennit.db`, `sennit.db-wal` and `sennit.db-shm`, then throw `` new Error(`Sennit could not import your existing data from ${home}: ${message}. Nothing was changed; your files are as they were.`) ``.

- [ ] **Step 1: Write the failing tests** in `import-legacy.test.ts`:
  - `imports everything`: fixture → summary counts match; `loadSettings`, `ProjectStore.load(...).list()` (order kept), `SessionLog.open(...).readAll()`, `FeatureStore.loadAll/readSpec(1)/readSpec(2)/readStart/readReviews` all equal what the fixture wrote.
  - `imports once`: `ensureImported` twice → the second returns `null`, and row counts are unchanged.
  - `skips what one item breaks`: a corrupt event line, a duplicate seq, a session folder without `meta.json`, a corrupt review file, a feature folder with invalid `feature.json` → all reported in `skipped` with paths; everything else imported.
  - `spec files out of step`: `specVersion: 1`, `spec.1.md` = A, `spec.md` = B → versions 1 = A, 2 = B; feature `specVersion` 2.
  - `aborts on bad settings or projects`: invalid `settings.json` → rejects with `ImportAbort` naming `settings.json`, no rows written, no `imported_at`. Same for `projects.json`.
  - `leaves the old files untouched`: hash every file under the fixture home before and after the import → identical (ignoring `sennit.db*`).
  - `empty home imports nothing and sets the marker`.
  In `app.test.ts`: `createSennit imports an old home` (fixture home → `GET` the sessions/features through the app shows them) and `a failed import leaves no database` (invalid `settings.json` → `createSennit` rejects with the message above; no `sennit.db*` files in the home).

- [ ] **Step 2: Run to see them fail.** `npx vitest run server/db/import-legacy.test.ts` → FAIL.

- [ ] **Step 3: Implement `import-legacy.ts`, the fixture writer, and the `createSennit` hook.**

- [ ] **Step 4: Run the whole suite and typecheck.** PASS.

- [ ] **Step 5: Commit.** `git commit -am "feat(db): import the old file store once on first start"` (add new files).

---

### Task 6: `sennit import-check`

**Files:**
- Modify: `server/cli.ts`
- Test: `server/cli.test.ts`

**Interfaces:**
- Consumes: `openDb`, `migrate`, `importLegacy`, `formatImportSummary`, `sennitHome`.
- Produces:
  - `parseArgs` accepts a leading `import-check` command with an optional home path: `CliArgs` gains `command?: { kind: 'import-check'; home?: string }`. Server options after it are an error: `` `import-check takes only an optional folder.` ``
  - `importCheck(home: string, log = console.log): Promise<number>`, which returns the exit code. It makes a temp folder under `os.tmpdir()`, opens and migrates a database there, runs `importLegacy` against `home`, logs `formatImportSummary` (or the `ImportAbort` message), closes the db, removes the temp folder, and returns 0 on success, 1 on abort. It never writes under `home`, never claims `server.json`, and starts no server.
  - The CLI entry runs `importCheck(command.home ?? sennitHome())` and exits with its code, before any instance handling.

- [ ] **Step 1: Write the failing tests:** `parses import-check with and without a folder`, `rejects server options after import-check`, `importCheck reports a fixture home and writes nothing there` (use `writeLegacyHome`; the home's file list and hashes are unchanged; return 0; the logged text contains the session count), `importCheck returns 1 on a bad settings.json`.

- [ ] **Step 2: Run to see them fail.** `npx vitest run server/cli.test.ts` → FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the whole suite and typecheck.** PASS.

- [ ] **Step 5: Commit.** `git commit -am "feat(cli): sennit import-check dry-runs the store import"`

---

### Task 7: Tidy up and document

**Files:**
- Modify: `server/store/json-file.ts` (+ its test), `docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, `docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`

- [ ] **Step 1: Remove dead file helpers.** `grep -rn "writeJsonAtomic" server` → if only `json-file.ts` and its test use it, delete it and its tests. Keep `readJson`.

- [ ] **Step 2: Point the old store sections at the new design.** Under each "Local store" heading in the two specs, add one line: `Superseded by 2026-12-08-sqlite-store-design.md: this data now lives in sennit.db; only raw.jsonl and server.json remain files.`

- [ ] **Step 3: End-to-end check.** `npx vitest run` → all PASS (note the count), `npm run typecheck` → clean, `npm run build` → succeeds. Then `node dist/server/cli.js import-check <scratch home made by writeLegacyHome>` → prints a summary and exits 0.

- [ ] **Step 4: Commit.** `git commit -am "chore(store): drop the atomic JSON writer and point old specs at the SQLite store"`

---

### Cutover (the user does this; not an implementer task)

The user's live Sennit runs from `~/.sennit`. Implementers never touch it, and never stop or restart the running Sennit. After merge, hand the user these steps:

1. `npm run build`.
2. `node dist/server/cli.js import-check` reads the real `~/.sennit` into a throwaway database and prints what would be imported. Check the counts and the skipped list.
3. Quit the running Sennit, then start the new build. The first start imports. The old files stay as a backup.
4. Going back to an old build afterwards loses anything done since the import (the user's accepted trade-off), and anything done in the old build is ignored on the next upgrade.
