import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sessionDir } from '../paths.ts';
import { tmpHome } from '../../test/helpers.ts';
import { writeJsonAtomic } from './json-file.ts';
import { RAW_LOG_CAP_BYTES, SessionLog } from './session-log.ts';
import type { SessionMeta } from './session-log.ts';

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
beforeEach(async () => {
  home = await tmpHome();
});
afterEach(async () => {
  await home.cleanup();
});

describe('SessionLog', () => {
  // M5: POSIX only; Windows has no such modes.
  it.skipIf(process.platform === 'win32')('creates the home and its folders 0700 and the log files 0600', async () => {
    const sennitHome = path.join(home.dir, 'fresh-home');
    const log = await SessionLog.create(sennitHome, meta());
    log.append({ type: 'notice', level: 'info', text: 'x' });
    log.raw('in', { x: 1 });
    await log.close();
    const mode = async (p: string) => (await fs.stat(p)).mode & 0o777;
    expect(await mode(sennitHome)).toBe(0o700);
    expect(await mode(path.join(sennitHome, 'sessions'))).toBe(0o700);
    expect(await mode(sessionDir(sennitHome, 's1'))).toBe(0o700);
    expect(await mode(path.join(sessionDir(sennitHome, 's1'), 'events.jsonl'))).toBe(0o600);
    expect(await mode(path.join(sessionDir(sennitHome, 's1'), 'raw.jsonl'))).toBe(0o600);
    const other = path.join(home.dir, 'json-home');
    await writeJsonAtomic(path.join(other, 'sub', 'settings.json'), {});
    expect(await mode(other)).toBe(0o700);
    expect(await mode(path.join(other, 'sub'))).toBe(0o700);
  });

  it('appends ordered envelopes and reads them back after reopen', async () => {
    const log = await SessionLog.create(home.dir, meta());
    const a = log.append({ type: 'state', state: 'running' });
    const b = log.append({ type: 'state', state: 'idle' });
    const c = log.append({ type: 'user.queue', id: 'q', queue: 'done' });
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
    expect(new Date(a.at).toISOString()).toBe(a.at);
    await log.close();
    const again = await SessionLog.open(home.dir, 's1');
    expect(await again.readAll()).toEqual([a, b, c]);
    await again.close();
  });

  it('continues seq when reopened', async () => {
    const log = await SessionLog.create(home.dir, meta());
    log.append({ type: 'state', state: 'running' });
    log.append({ type: 'state', state: 'idle' });
    await log.close();
    const again = await SessionLog.open(home.dir, 's1');
    expect(again.append({ type: 'state', state: 'running' }).seq).toBe(3);
    await again.close();
    const third = await SessionLog.open(home.dir, 's1');
    expect((await third.readAll()).map((e) => e.seq)).toEqual([1, 2, 3]);
    await third.close();
  });

  it('skips a truncated last line and keeps later appends intact', async () => {
    const log = await SessionLog.create(home.dir, meta());
    log.append({ type: 'state', state: 'running' });
    await log.close();
    const file = path.join(sessionDir(home.dir, 's1'), 'events.jsonl');
    await fs.appendFile(file, '{"seq":2,"at":"2026-01-01T00:0');
    const again = await SessionLog.open(home.dir, 's1');
    expect((await again.readAll()).map((e) => e.seq)).toEqual([1]);
    expect(again.append({ type: 'state', state: 'idle' }).seq).toBe(2);
    await again.close();
    const third = await SessionLog.open(home.dir, 's1');
    expect((await third.readAll()).map((e) => e.seq)).toEqual([1, 2]);
    await third.close();
  });

  it('persists meta patches', async () => {
    const log = await SessionLog.create(home.dir, meta());
    await log.saveMeta({ title: 'New', wasWorking: true });
    expect(log.meta.title).toBe('New');
    await log.close();
    const again = await SessionLog.open(home.dir, 's1');
    expect(again.meta).toMatchObject({ id: 's1', title: 'New', wasWorking: true });
    await again.close();
  });

  it('writes raw frames and rotates past the cap without losing frames', async () => {
    const log = await SessionLog.create(home.dir, meta());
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
    const log = await SessionLog.create(home.dir, meta());
    const dir = sessionDir(home.dir, 's1');
    log.raw('out', 'a'.repeat(RAW_LOG_CAP_BYTES));
    log.raw('out', 'b'.repeat(RAW_LOG_CAP_BYTES));
    await log.close();
    const rotated = await fs.readFile(path.join(dir, 'raw.1.jsonl'), 'utf8');
    expect(rotated).toContain('bbbb');
    expect(rotated).not.toContain('aaaa');
  });

  it('surfaces an events write failure through append, close and onError', async () => {
    const dir = sessionDir(home.dir, 's1');
    await fs.mkdir(path.join(dir, 'events.jsonl'), { recursive: true }); // opening a directory for append fails
    const errors: Error[] = [];
    const log = await SessionLog.create(home.dir, meta(), { onError: (e) => errors.push(e) });
    log.append({ type: 'state', state: 'running' }); // the failing open surfaces on first write
    await new Promise((r) => setTimeout(r, 50));
    expect(errors).toHaveLength(1);
    expect(() => log.append({ type: 'state', state: 'idle' })).toThrow();
    await expect(log.readAll()).rejects.toThrow();
    await expect(log.close()).rejects.toThrow();
    expect(errors).toHaveLength(1);
  });

  it('keeps events working when only the raw log fails', async () => {
    const dir = sessionDir(home.dir, 's1');
    await fs.mkdir(path.join(dir, 'raw.jsonl'), { recursive: true });
    const errors: Error[] = [];
    const log = await SessionLog.create(home.dir, meta(), { onError: (e) => errors.push(e) });
    log.raw('in', 0); // the failing open surfaces on first write
    await new Promise((r) => setTimeout(r, 50));
    expect(errors).toHaveLength(1);
    log.raw('in', 1);
    expect(log.append({ type: 'state', state: 'idle' }).seq).toBe(1);
    await log.close();
  });

  it('throws on append after close', async () => {
    const log = await SessionLog.create(home.dir, meta());
    await log.close();
    expect(() => log.append({ type: 'state', state: 'idle' })).toThrow('session log is closed');
    expect(() => log.raw('in', 1)).not.toThrow();
  });

  it('resolves concurrent close calls only after flush', async () => {
    const log = await SessionLog.create(home.dir, meta());
    log.append({ type: 'state', state: 'idle' });
    const [a, b] = [log.close(), log.close()];
    await Promise.all([a, b]);
    const text = await fs.readFile(path.join(sessionDir(home.dir, 's1'), 'events.jsonl'), 'utf8');
    expect(text.trim().split('\n')).toHaveLength(1);
  });

  it('deletes the folder while a close is pending', async () => {
    const log = await SessionLog.create(home.dir, meta());
    log.append({ type: 'state', state: 'idle' });
    const closing = log.close();
    await log.delete();
    await closing;
    await expect(fs.stat(sessionDir(home.dir, 's1'))).rejects.toThrow();
  });

  it('lists ids and deletes the folder', async () => {
    expect(await SessionLog.listIds(home.dir)).toEqual([]);
    const a = await SessionLog.create(home.dir, meta('a'));
    const b = await SessionLog.create(home.dir, meta('b'));
    a.append({ type: 'state', state: 'idle' });
    expect((await SessionLog.listIds(home.dir)).sort()).toEqual(['a', 'b']);
    await a.delete();
    await b.close();
    expect(await SessionLog.listIds(home.dir)).toEqual(['b']);
    await expect(fs.stat(sessionDir(home.dir, 'a'))).rejects.toThrow();
  });
});
