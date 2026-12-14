import fs from 'node:fs';
import path from 'node:path';
import { PRIVATE_DIR } from '../paths.ts';
import { dbFile, openDb, transaction, type Db } from './db.ts';

export const SCHEMA_V1 = `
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
`;

export const SCHEMA_V2 = `
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, sender_feature TEXT NOT NULL, sender_lane TEXT,
  kind TEXT NOT NULL, doc TEXT NOT NULL
) STRICT;
CREATE TABLE message_recipients (
  message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  assess TEXT NOT NULL, assessment TEXT,
  delivered_session TEXT, delivered_task TEXT, delivered_at TEXT,
  PRIMARY KEY (message_id, feature_id)
) STRICT;
CREATE INDEX message_recipients_feature ON message_recipients (feature_id);
`;

export const SCHEMA_V3 = `
CREATE TABLE plugins (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, current_version INTEGER,
  abilities_changed INTEGER NOT NULL DEFAULT 0, work_holder TEXT, work_base INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE TABLE plugin_versions (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, number INTEGER NOT NULL,
  manifest TEXT NOT NULL, note TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (plugin_id, number)) STRICT;
CREATE TABLE plugin_files (plugin_id TEXT NOT NULL, number INTEGER NOT NULL, path TEXT NOT NULL, content BLOB NOT NULL,
  PRIMARY KEY (plugin_id, number, path), FOREIGN KEY (plugin_id, number) REFERENCES plugin_versions (plugin_id, number) ON DELETE CASCADE) STRICT;
CREATE TABLE plugin_gates (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, ability TEXT NOT NULL,
  action TEXT NOT NULL, set_by TEXT NOT NULL, PRIMARY KEY (plugin_id, ability)) STRICT;
CREATE TABLE plugin_data (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (plugin_id, project_id, key)) STRICT;
`;

export const SCHEMA_V4 = `
CREATE TABLE plugin_commands (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, argv TEXT NOT NULL,
  approved_at TEXT NOT NULL, PRIMARY KEY (plugin_id, argv)) STRICT;
`;

export const SCHEMA_V5 = `
CREATE TABLE plugin_changes (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  path TEXT NOT NULL, sensitive INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (plugin_id, project_id, path)) STRICT;
CREATE TABLE plugin_command_allows (plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE, project_id TEXT NOT NULL,
  argv TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (plugin_id, project_id, argv)) STRICT;
-- One row that only ever counts up, so a change number is never reused after a plugin (and its changes) is removed.
CREATE TABLE plugin_change_counter (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL) STRICT;
INSERT INTO plugin_change_counter (id, seq) VALUES (1, 0);
`;

/** Index 0 is version 1. Never edit a shipped entry; append a new one. */
export const MIGRATIONS: readonly string[] = [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5];

export class DbTooNewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DbTooNewError';
  }
}

function userVersion(db: Db): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function backupAndPrune(db: Db, file: string, v: number): string {
  const backup = `${file}.bak-v${v}`;
  fs.rmSync(backup, { force: true });
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.bak-v`;
  const kept = fs
    .readdirSync(dir)
    .flatMap((name) => {
      const m = name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
      return m ? [{ name, n: Number(name.slice(prefix.length)) }] : [];
    })
    .sort((a, b) => b.n - a.n);
  for (const old of kept.slice(2)) fs.rmSync(path.join(dir, old.name), { force: true });
  return backup;
}

export function migrate(
  db: Db,
  file: string | null,
  migrations: readonly string[] = MIGRATIONS,
): { from: number; to: number; backup?: string } {
  const from = userVersion(db);
  if (from > migrations.length) {
    throw new DbTooNewError(
      `${file ?? 'database'} was written by a newer Sennit (database version ${from}); this Sennit supports up to version ${migrations.length}. Update Sennit to use it.`,
    );
  }
  let backup: string | undefined;
  if (from > 0 && from < migrations.length && file) backup = backupAndPrune(db, file, from);
  for (let i = from; i < migrations.length; i++) {
    const n = i + 1;
    transaction(db, () => {
      if (userVersion(db) >= n) return;
      db.exec(migrations[i]!);
      db.exec(`PRAGMA user_version = ${n}`);
    });
  }
  const to = userVersion(db);
  return backup ? { from, to, backup } : { from, to };
}

export function openStore(home: string): Db {
  fs.mkdirSync(home, { recursive: true, mode: PRIVATE_DIR });
  const file = dbFile(home);
  const db = openDb(file);
  try {
    migrate(db, file);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}
