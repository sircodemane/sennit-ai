import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpHome } from '../../test/helpers.ts';
import { openTestDb } from '../../test/db.ts';
import { dbFile, getMeta, openDb, setMeta, transaction, type Db } from './db.ts';
import { openStore } from './migrations.ts';

describe('db', () => {
  let db: Db;
  beforeEach(() => {
    db = openTestDb();
  });
  afterEach(() => db.close());

  it('transaction commits', () => {
    transaction(db, () => setMeta(db, 'a', '1'));
    expect(getMeta(db, 'a')).toBe('1');
  });

  it('transaction rolls back on throw', () => {
    expect(() =>
      transaction(db, () => {
        setMeta(db, 'a', '1');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(getMeta(db, 'a')).toBeUndefined();
    expect(db.isTransaction).toBe(false);
  });

  it('nested transaction runs inside the outer one', () => {
    expect(() =>
      transaction(db, () => {
        transaction(db, () => setMeta(db, 'a', '1'));
        expect(getMeta(db, 'a')).toBe('1');
        throw new Error('outer');
      }),
    ).toThrow('outer');
    expect(getMeta(db, 'a')).toBeUndefined();
  });

  it('meta get/set', () => {
    expect(getMeta(db, 'k')).toBeUndefined();
    setMeta(db, 'k', 'v1');
    setMeta(db, 'k', 'v2');
    expect(getMeta(db, 'k')).toBe('v2');
  });

  it('pragmas applied', async () => {
    const home = await tmpHome();
    const file = openStore(home.dir);
    try {
      const mode = file.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      const fk = file.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
      expect(mode.journal_mode).toBe('wal');
      expect(fk.foreign_keys).toBe(1);
      expect(dbFile(home.dir)).toBe(path.join(home.dir, 'sennit.db'));
    } finally {
      file.close();
      await home.cleanup();
    }
    expect(openDb(':memory:').close()).toBeUndefined();
  });
});
