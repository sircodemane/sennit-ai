import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { tmpHome } from '../../test/helpers.ts';
import { ProjectStore } from './projects.ts';

const run = promisify(execFile);
const homes: { dir: string; cleanup(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((h) => h.cleanup()));
});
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
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'my-app');
    const store = await ProjectStore.load(home);
    const p = await store.add(dir);
    expect(p.name).toBe('my-app');
    expect(p.gitRoot).toBeUndefined();
    expect(store.get(p.id)).toEqual(p);
    const again = await ProjectStore.load(home);
    expect(again.list()).toEqual([p]);
  });

  it('returns the existing project for the same folder written differently', async () => {
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'Proj');
    const store = await ProjectStore.load(home);
    const a = await store.add(dir);
    const variant = process.platform === 'win32' ? dir.toUpperCase().replaceAll('\\', '/') + '/' : dir + path.sep;
    const b = await store.add(variant);
    expect(b.id).toBe(a.id);
    expect(store.list()).toHaveLength(1);
  });

  it('rejects a missing path or a file', async () => {
    const home = await tmp();
    const base = await tmp();
    const store = await ProjectStore.load(home);
    const missing = path.join(base, 'nope');
    await expect(store.add(missing)).rejects.toThrow(`Not a folder: ${missing}`);
    const f = path.join(base, 'f.txt');
    await fs.writeFile(f, 'x');
    await expect(store.add(f)).rejects.toThrow(`Not a folder: ${f}`);
  });

  it('fills gitRoot and branch in a git repo and lists worktrees', async () => {
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'repo');
    await run('git', ['init'], { cwd: dir });
    await run('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await run('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await run('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'a.txt'), 'a');
    await run('git', ['add', '.'], { cwd: dir });
    await run('git', ['commit', '-m', 'init'], { cwd: dir });
    const expected = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim();
    const store = await ProjectStore.load(home);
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
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'plain');
    const store = await ProjectStore.load(home);
    const p = await store.add(dir);
    expect(p.gitRoot).toBeUndefined();
    expect(await store.worktrees(p.id)).toEqual([{ path: p.path }]);
  });

  it('rename changes only the name, persisted; an empty name is refused', async () => {
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'orig');
    const store = await ProjectStore.load(home);
    const p = await store.add(dir);
    expect(await store.rename(p.id, '  Renamed  ')).toMatchObject({ id: p.id, name: 'Renamed', path: p.path });
    expect((await ProjectStore.load(home)).get(p.id)?.name).toBe('Renamed');
    await expect(store.rename(p.id, '   ')).rejects.toThrow('A name cannot be empty');
    await expect(store.rename('nope', 'x')).rejects.toThrow();
  });

  it('remove drops the project but leaves the folder', async () => {
    const home = await tmp();
    const dir = await mkdir(await tmp(), 'keep');
    const store = await ProjectStore.load(home);
    const p = await store.add(dir);
    await store.remove(p.id);
    expect(store.list()).toEqual([]);
    expect(JSON.parse(await fs.readFile(path.join(home, 'projects.json'), 'utf8'))).toEqual([]);
    await expect(fs.stat(dir)).resolves.toBeDefined();
  });
});
