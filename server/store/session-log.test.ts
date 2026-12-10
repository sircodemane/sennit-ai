import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, dbFile, type Db } from '../db/db.ts';
import { migrate } from '../db/migrations.ts';
import { sessionDir } from '../paths.ts';
import { tmpHome } from '../../test/helpers.ts';
import { openTestDb } from '../../test/db.ts';
import { RAW_LOG_CAP_BYTES, SessionLog } from './session-log.ts';
import type { SessionMeta } from './session-log.ts';
import type { NormalizedEvent } from '../../shared/types.ts';

const meta = (id = 's1'): SessionMeta => ({
  id,
  projectId: 'p1',
  title: 'T',
  cwd: '/x',
  model: 'm',
  permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActiveAt: '2026-01-01T00:00:00.000Z',
});

let home: Awaited<ReturnType<typeof tmpHome>>;
let db: Db;
beforeEach(async () => {
  home = await tmpHome();
  db = openTestDb();
});
afterEach(async () => {
  db.close();
  await home.cleanup();
});

describe('SessionLog', () => {
  // M5: POSIX only; Windows has no such modes.
  it.skipIf(process.platform === 'win32')('creates the home and its folders 0700 and the log files 0600', async () => {
    const sennitHome = path.join(home.dir, 'fresh-home');
    const log = await SessionLog.create(db, sennitHome, meta());
    log.append({ type: 'notice', level: 'info', text: 'x' });
    log.raw('in', { x: 1 });
    await log.close();
    const mode = async (p: string) => (await fs.stat(p)).mode & 0o777;
    expect(await mode(sennitHome)).toBe(0o700);
    expect(await mode(path.join(sennitHome, 'sessions'))).toBe(0o700);
    expect(await mode(sessionDir(sennitHome, 's1'))).toBe(0o700);
    expect(await mode(path.join(sessionDir(sennitHome, 's1'), 'raw.jsonl'))).toBe(0o600);
  });

  it('appends ordered envelopes and reads them back after reopen', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    const a = log.append({ type: 'state', state: 'running' });
    const b = log.append({ type: 'state', state: 'idle' });
    const c = log.append({ type: 'user.queue', id: 'q', queue: 'done' });
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
    expect(new Date(a.at).toISOString()).toBe(a.at);
    await log.close();
    const again = await SessionLog.open(db, home.dir, 's1');
    expect(await again.readAll()).toEqual([a, b, c]);
    await again.close();
  });

  it('continues seq when reopened', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    log.append({ type: 'state', state: 'running' });
    log.append({ type: 'state', state: 'idle' });
    await log.close();
    const again = await SessionLog.open(db, home.dir, 's1');
    expect(again.append({ type: 'state', state: 'running' }).seq).toBe(3);
    await again.close();
    const third = await SessionLog.open(db, home.dir, 's1');
    expect((await third.readAll()).map((e) => e.seq)).toEqual([1, 2, 3]);
    await third.close();
  });

  it('persists meta patches', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    await log.saveMeta({ title: 'New', wasWorking: true });
    expect(log.meta.title).toBe('New');
    await log.close();
    const again = await SessionLog.open(db, home.dir, 's1');
    expect(again.meta).toMatchObject({ id: 's1', title: 'New', wasWorking: true });
    await again.close();
  });

  it('writes raw frames and rotates past the cap without losing frames', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    const dir = sessionDir(home.dir, 's1');
    log.raw('in', { hello: 1 });
    log.raw('out', 'x'.repeat(RAW_LOG_CAP_BYTES));
    log.raw('in', { after: 1 });
    await log.close();
    const first = (await fs.readFile(path.join(dir, 'raw.1.jsonl'), 'utf8')).trim().split('\n');
    expect(first).toHaveLength(2);
    const line = JSON.parse(first[0]);
    expect(line).toMatchObject({ dir: 'in', frame: { hello: 1 } });
    expect(typeof line.at).toBe('string');
    const current = (await fs.readFile(path.join(dir, 'raw.jsonl'), 'utf8')).trim().split('\n');
    expect(current.map((l) => JSON.parse(l).frame)).toEqual([{ after: 1 }]);
  });

  it('replaces an older raw.1.jsonl on rotation', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    const dir = sessionDir(home.dir, 's1');
    log.raw('out', 'a'.repeat(RAW_LOG_CAP_BYTES));
    log.raw('out', 'b'.repeat(RAW_LOG_CAP_BYTES));
    await log.close();
    const rotated = await fs.readFile(path.join(dir, 'raw.1.jsonl'), 'utf8');
    expect(rotated).toContain('bbbb');
    expect(rotated).not.toContain('aaaa');
  });

  it('keeps events working when only the raw log fails', async () => {
    const dir = sessionDir(home.dir, 's1');
    await fs.mkdir(path.join(dir, 'raw.jsonl'), { recursive: true });
    const errors: Error[] = [];
    const log = await SessionLog.create(db, home.dir, meta(), { onError: (e) => errors.push(e) });
    log.raw('in', 0); // the failing open surfaces on first write
    await new Promise((r) => setTimeout(r, 50));
    expect(errors).toHaveLength(1);
    log.raw('in', 1);
    expect(log.append({ type: 'state', state: 'idle' }).seq).toBe(1);
    await log.close();
  });

  it('throws on append after close', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    await log.close();
    expect(() => log.append({ type: 'state', state: 'idle' })).toThrow('session log is closed');
    expect(() => log.raw('in', 1)).not.toThrow();
  });

  it('resolves concurrent close calls only after flush', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    log.append({ type: 'state', state: 'idle' });
    const [a, b] = [log.close(), log.close()];
    await Promise.all([a, b]);
    expect(await log.readAll()).toHaveLength(1);
  });

  it('deletes the folder while a close is pending', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    log.append({ type: 'state', state: 'idle' });
    const closing = log.close();
    await log.delete();
    await closing;
    await expect(fs.stat(sessionDir(home.dir, 's1'))).rejects.toThrow();
  });

  it('lists ids and deletes the folder', async () => {
    expect(SessionLog.listIds(db)).toEqual([]);
    const a = await SessionLog.create(db, home.dir, meta('a'));
    const b = await SessionLog.create(db, home.dir, meta('b'));
    a.append({ type: 'state', state: 'idle' });
    expect(SessionLog.listIds(db).sort()).toEqual(['a', 'b']);
    await a.delete();
    await b.close();
    expect(SessionLog.listIds(db)).toEqual(['b']);
    await expect(fs.stat(sessionDir(home.dir, 'a'))).rejects.toThrow();
  });

  it('events survive reopen in order', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    for (const state of ['running', 'idle', 'running'] as const) log.append({ type: 'state', state });
    await log.close();
    const again = await SessionLog.open(db, home.dir, 's1');
    expect((await again.readAll()).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(again.lastSeq).toBe(3);
    expect(again.append({ type: 'state', state: 'idle' }).seq).toBe(4);
    await again.close();
  });

  it('open throws for an unknown session', async () => {
    await expect(SessionLog.open(db, home.dir, 'nope')).rejects.toThrow('Session nope is not in the store');
  });

  it('a failed insert reports once and throws', async () => {
    const errors: Array<[Error, string]> = [];
    const log = await SessionLog.create(db, home.dir, meta(), { onError: (e, source) => errors.push([e, source]) });
    db.exec('DROP TABLE events');
    expect(() => log.append({ type: 'state', state: 'running' })).toThrow();
    expect(() => log.append({ type: 'state', state: 'idle' })).toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toBe('events');
    await log.close();
  });

  it('close leaves the database open', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    await log.close();
    expect(() => db.prepare('SELECT 1').get()).not.toThrow();
  });

  it('delete keeps old-layout files', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    const dir = sessionDir(home.dir, 's1');
    log.append({ type: 'state', state: 'idle' });
    log.raw('in', 1);
    await fs.writeFile(path.join(dir, 'meta.json'), '{}');
    await fs.writeFile(path.join(dir, 'events.jsonl'), '');
    await log.delete();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM events').get()).toEqual({ n: 0 });
    await expect(fs.stat(path.join(dir, 'raw.jsonl'))).rejects.toThrow();
    await fs.stat(path.join(dir, 'meta.json'));
    await fs.stat(path.join(dir, 'events.jsonl'));
  });

  it('delete removes an emptied folder', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    log.raw('in', 1);
    await log.delete();
    await expect(fs.stat(sessionDir(home.dir, 's1'))).rejects.toThrow();
  });

  it('meta columns follow the doc', async () => {
    const log = await SessionLog.create(db, home.dir, meta());
    await log.saveMeta({ lastActiveAt: '2026-02-02T00:00:00.000Z', workflow: { featureId: 'f', taskId: 't1', role: 'implementer', kind: 'implementer' } });
    expect(db.prepare('SELECT feature_id, task_id, role, last_active_at FROM sessions').get()).toEqual({
      feature_id: 'f', task_id: 't1', role: 'implementer', last_active_at: '2026-02-02T00:00:00.000Z',
    });
    await log.close();
  });

  it('append keeps up with streaming', async () => {
    const file = openDb(dbFile(home.dir));
    migrate(file, null);
    const log = await SessionLog.create(file, home.dir, meta());
    const start = performance.now();
    for (let i = 0; i < 5000; i++) log.append({ type: 'state', state: 'running' });
    const ms = performance.now() - start;
    console.log(`5000 appends: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
    await log.close();
    file.close();
  });

  describe('lastEventOf', () => {
    const ready: NormalizedEvent = { type: 'session.ready', claudeSessionId: 'c', cliVersion: '1', account: null, models: [] };
    const exited: NormalizedEvent = { type: 'session.exited', code: 0, reason: 'done' };

    it('returns the latest event of the given types', async () => {
      const log = await SessionLog.create(db, home.dir, meta());
      log.append(ready);
      const exit = log.append(exited);
      const again = log.append(ready);
      log.append({ type: 'state', state: 'running' });
      expect(log.lastEventOf(['session.ready', 'session.exited'])).toEqual(again);
      expect(log.lastEventOf(['session.exited'])).toEqual(exit);
      await log.close();
    });

    it('returns undefined for an empty log or one with no matching type', async () => {
      const log = await SessionLog.create(db, home.dir, meta());
      expect(log.lastEventOf(['session.ready'])).toBeUndefined();
      log.append({ type: 'state', state: 'running' });
      expect(log.lastEventOf(['session.ready', 'session.exited'])).toBeUndefined();
      await log.close();
    });

    it("ignores other sessions' events", async () => {
      const other = await SessionLog.create(db, home.dir, meta('s2'));
      other.append(ready);
      const log = await SessionLog.create(db, home.dir, meta());
      log.append({ type: 'state', state: 'idle' });
      expect(log.lastEventOf(['session.ready'])).toBeUndefined();
      await Promise.all([log.close(), other.close()]);
    });

    it('asks SQLite for the one row rather than reading the log', async () => {
      const log = await SessionLog.create(db, home.dir, meta());
      log.append(ready);
      const sql: string[] = [];
      const prepare = db.prepare.bind(db);
      db.prepare = ((q: string) => (sql.push(q), prepare(q))) as Db['prepare'];
      log.lastEventOf(['session.ready', 'session.exited']);
      db.prepare = prepare;
      expect(sql).toHaveLength(1);
      expect(sql[0]).toMatch(/json_extract\(event, '\$\.type'\) IN \(\?, \?\)/);
      expect(sql[0]).toMatch(/ORDER BY seq DESC LIMIT 1/);
      await log.close();
    });
  });
});
