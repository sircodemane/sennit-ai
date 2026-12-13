import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { tmpHome } from '../../test/helpers.ts';
import { openTestDb } from '../../test/db.ts';
import type { Db } from '../db/db.ts';
import { ProjectStore, writeProjectRows } from './projects.ts';

const run = promisify(execFile);
const homes: { dir: string; cleanup(): Promise<void> }[] = [];
const dbs: Db[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) db.close();
  await Promise.all(homes.splice(0).map((h) => h.cleanup()));
});
function testDb(): Db {
  const db = openTestDb();
  dbs.push(db);
  return db;
}
async function tmp() {
  const h = await tmpHome();
  homes.push(h);
  return h.dir;
}
async function mkdir(parent: string, name: string) {
  const d = path.join(parent, name);
  await fs.mkdir(d, { recursive: true });
  return d;
}

describe('ProjectStore', () => {
  it('adds a folder with its basename and a stable id, persisted', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'my-app');
    const store = await ProjectStore.load(db);
    const p = await store.add(dir);
    expect(p.name).toBe('my-app');
    expect(p.gitRoot).toBeUndefined();
    expect(store.get(p.id)).toEqual(p);
    const again = await ProjectStore.load(db);
    expect(again.list()).toEqual([p]);
  });

  it('returns the existing project for the same folder written differently', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'Proj');
    const store = await ProjectStore.load(db);
    const a = await store.add(dir);
    const variant = process.platform === 'win32' ? dir.toUpperCase().replaceAll('\\', '/') + '/' : dir + path.sep;
    const b = await store.add(variant);
    expect(b.id).toBe(a.id);
    expect(store.list()).toHaveLength(1);
  });

  it('rejects a missing path or a file', async () => {
    const db = testDb();
    const base = await tmp();
    const store = await ProjectStore.load(db);
    const missing = path.join(base, 'nope');
    await expect(store.add(missing)).rejects.toThrow(`Not a folder: ${missing}`);
    const f = path.join(base, 'f.txt');
    await fs.writeFile(f, 'x');
    await expect(store.add(f)).rejects.toThrow(`Not a folder: ${f}`);
  });

  it('fills gitRoot and branch in a git repo and lists worktrees', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'repo');
    await run('git', ['init'], { cwd: dir });
    await run('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await run('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await run('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'a.txt'), 'a');
    await run('git', ['add', '.'], { cwd: dir });
    await run('git', ['commit', '-m', 'init'], { cwd: dir });
    const expected = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim();
    const store = await ProjectStore.load(db);
    const p = await store.add(dir);
    expect(p.branch).toBe(expected);
    expect(p.gitRoot).toBeDefined();
    expect(await fs.realpath(p.gitRoot!)).toBe(await fs.realpath(dir));
    const wts = await store.worktrees(p.id);
    expect(wts).toHaveLength(1);
    expect(await fs.realpath(wts[0].path)).toBe(await fs.realpath(dir));
    expect(wts[0].branch).toBe(expected);
  });

  it('outside git: no gitRoot, worktrees is just the folder', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'plain');
    const store = await ProjectStore.load(db);
    const p = await store.add(dir);
    expect(p.gitRoot).toBeUndefined();
    expect(await store.worktrees(p.id)).toEqual([{ path: p.path }]);
  });

  it('rename changes only the name, persisted; an empty name is refused', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'orig');
    const store = await ProjectStore.load(db);
    const p = await store.add(dir);
    expect(await store.rename(p.id, '  Renamed  ')).toMatchObject({ id: p.id, name: 'Renamed', path: p.path });
    expect((await ProjectStore.load(db)).get(p.id)?.name).toBe('Renamed');
    await expect(store.rename(p.id, '   ')).rejects.toThrow('A name cannot be empty');
    await expect(store.rename('nope', 'x')).rejects.toThrow();
  });

  it('project order survives reload', async () => {
    const db = testDb();
    const base = await tmp();
    const store = ProjectStore.load(db);
    const a = await store.add(await mkdir(base, 'a'));
    const b = await store.add(await mkdir(base, 'b'));
    const c = await store.add(await mkdir(base, 'c'));
    await store.remove(b.id);
    const d = await store.add(await mkdir(base, 'd'));
    expect(ProjectStore.load(db).list().map((p) => p.id)).toEqual([a.id, c.id, d.id]);
  });

  it('remove drops the project but leaves the folder', async () => {
    const db = testDb();
    const dir = await mkdir(await tmp(), 'keep');
    const store = await ProjectStore.load(db);
    const p = await store.add(dir);
    await store.remove(p.id);
    expect(store.list()).toEqual([]);
    expect(ProjectStore.load(db).list()).toEqual([]);
    await expect(fs.stat(dir)).resolves.toBeDefined();
  });

  it('adding a folder by a link and by its target gives one project, stored by its real path', async () => {
    const db = testDb();
    const base = await tmp();
    const target = await mkdir(base, 'target');
    const link = path.join(base, 'link');
    await fs.symlink(target, link, 'junction');
    const store = ProjectStore.load(db);
    const a = await store.add(link);
    const b = await store.add(target);
    expect(b.id).toBe(a.id);
    expect(store.list()).toHaveLength(1);
    expect(a.path).toBe(await fs.realpath(target));
  });

  it("load keeps a missing project's path as stored", async () => {
    const db = testDb();
    const missing = path.join(await tmp(), 'gone');
    writeProjectRows(db, [{ id: 'p1', name: 'gone', path: missing }]);
    expect(ProjectStore.load(db).list()).toEqual([{ id: 'p1', name: 'gone', path: missing }]);
  });

  it('load resolves paths but never merges two projects', async () => {
    const db = testDb();
    const base = await tmp();
    const target = await mkdir(base, 'target');
    const link = path.join(base, 'link');
    await fs.symlink(target, link, 'junction');
    writeProjectRows(db, [
      { id: 'p1', name: 'one', path: link },
      { id: 'p2', name: 'two', path: target },
    ]);
    const real = await fs.realpath(target);
    expect(ProjectStore.load(db).list().map((p) => [p.id, p.path])).toEqual([['p1', real], ['p2', real]]);
    expect(ProjectStore.load(db).list().map((p) => [p.id, p.path])).toEqual([['p1', real], ['p2', real]]);
  });
});
