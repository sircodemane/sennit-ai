import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpHome } from '../../test/helpers.ts';
import { dbFile, getMeta, openDb, setMeta, type Db } from './db.ts';
import { DbTooNewError, MIGRATIONS, SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5, migrate, openStore } from './migrations.ts';

const version = (db: Db) =>
  (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

describe('migrations', () => {
  let home: Awaited<ReturnType<typeof tmpHome>>;
  beforeEach(async () => {
    home = await tmpHome();
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it('fresh database migrates to the latest version', () => {
    const db = openStore(home.dir);
    try {
      expect(version(db)).toBe(MIGRATIONS.length);
      const names = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
      ).map((r) => r.name);
      for (const t of ['meta', 'settings', 'projects', 'sessions', 'events', 'features', 'specs', 'tasks', 'reviews']) {
        expect(names).toContain(t);
      }
    } finally {
      db.close();
    }
    expect(fs.readdirSync(home.dir).filter((n) => n.includes('.bak-'))).toEqual([]);
  });

  it('upgrades an older database and backs it up first', () => {
    const file = dbFile(home.dir);
    let db = openDb(file);
    migrate(db, file, [SCHEMA_V1]);
    setMeta(db, 'k', 'v');
    db.close();
    db = openDb(file);
    let backup: string | undefined;
    try {
      const res = migrate(db, file, [SCHEMA_V1, 'CREATE TABLE extra (x TEXT) STRICT;']);
      expect(res).toEqual({ from: 1, to: 2, backup: `${file}.bak-v1` });
      backup = res.backup;
    } finally {
      db.close();
    }
    const b = openDb(backup!);
    try {
      expect(version(b)).toBe(1);
      expect(getMeta(b, 'k')).toBe('v');
    } finally {
      b.close();
    }
  });

  it('migrates a version 1 database to version 2 with a backup, keeping its rows', () => {
    const file = dbFile(home.dir);
    let db = openDb(file);
    migrate(db, file, [SCHEMA_V1]);
    db.prepare("INSERT INTO features (id, project_id, slug, phase, created_at, updated_at, doc) VALUES ('f1', 'p', 's', 'requirements', 'T', 'T', '{}')").run();
    db.close();
    db = openDb(file);
    try {
      const res = migrate(db, file, [SCHEMA_V1, SCHEMA_V2]);
      expect(res).toEqual({ from: 1, to: 2, backup: `${file}.bak-v1` });
      expect(db.prepare('SELECT id FROM features').all()).toEqual([{ id: 'f1' }]);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'messages'").all()).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('migrates a version 2 database to version 3 with a backup, adding the plugin tables', () => {
    const file = dbFile(home.dir);
    let db = openDb(file);
    migrate(db, file, [SCHEMA_V1, SCHEMA_V2]);
    db.close();
    db = openDb(file);
    try {
      const res = migrate(db, file, [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3]);
      expect(res).toEqual({ from: 2, to: 3, backup: `${file}.bak-v2` });
      const names = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
      ).map((r) => r.name);
      for (const t of ['plugins', 'plugin_versions', 'plugin_files', 'plugin_gates', 'plugin_data']) {
        expect(names).toContain(t);
      }
    } finally {
      db.close();
    }
    expect(fs.existsSync(`${file}.bak-v2`)).toBe(true);
  });

  it('migrates a version 3 database to version 4 with a backup, adding plugin_commands', () => {
    const file = dbFile(home.dir);
    let db = openDb(file);
    migrate(db, file, [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3]);
    db.close();
    db = openDb(file);
    try {
      const res = migrate(db, file, [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4]);
      expect(res).toEqual({ from: 3, to: 4, backup: `${file}.bak-v3` });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'plugin_commands'").all()).toHaveLength(1);
    } finally {
      db.close();
    }
    expect(fs.existsSync(`${file}.bak-v3`)).toBe(true);
  });

  it('migrates a version 4 database to version 5 with a backup, adding the change and allow tables', () => {
    const file = dbFile(home.dir);
    let db = openDb(file);
    migrate(db, file, [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4]);
    db.close();
    db = openDb(file);
    try {
      const res = migrate(db, file, [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4, SCHEMA_V5]);
      expect(res).toEqual({ from: 4, to: 5, backup: `${file}.bak-v4` });
      for (const t of ['plugin_changes', 'plugin_command_allows']) {
        expect(db.prepare('SELECT name FROM sqlite_master WHERE name = ?').all(t)).toHaveLength(1);
      }
    } finally {
      db.close();
    }
    expect(fs.existsSync(`${file}.bak-v4`)).toBe(true);
  });

  it('keeps only the two newest backups', () => {
    const file = dbFile(home.dir);
    const all = [SCHEMA_V1, 'CREATE TABLE a (x TEXT) STRICT;', 'CREATE TABLE b (x TEXT) STRICT;', 'CREATE TABLE c (x TEXT) STRICT;'];
    for (let n = 1; n <= 4; n++) {
      const db = openDb(file);
      migrate(db, file, all.slice(0, n));
      db.close();
    }
    const baks = fs.readdirSync(home.dir).filter((n) => n.includes('.bak-v')).sort();
    expect(baks).toEqual(['sennit.db.bak-v2', 'sennit.db.bak-v3']);
  });

  it('a failed migration rolls back and leaves the version', () => {
    const file = dbFile(home.dir);
    const db = openDb(file);
    try {
      migrate(db, file, [SCHEMA_V1]);
      expect(() => migrate(db, file, [SCHEMA_V1, 'CREATE TABLE broken ('])).toThrow();
      expect(version(db)).toBe(1);
    } finally {
      db.close();
    }
  });

  it('refuses a database newer than the code', () => {
    const file = dbFile(home.dir);
    const db = openDb(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    const before = fs.readFileSync(file);
    let err: unknown;
    try {
      openStore(home.dir);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(DbTooNewError);
    expect((err as Error).message).toContain('99');
    expect((err as Error).message).toContain(String(MIGRATIONS.length));
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
