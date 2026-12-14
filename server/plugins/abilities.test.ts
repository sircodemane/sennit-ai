import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ability, PluginCall, PluginManifest } from '../../shared/plugins.ts';
import { openDb } from '../db/db.ts';
import { migrate } from '../db/migrations.ts';
import { canonicalPathSync } from '../paths.ts';
import { PluginAbilities } from './abilities.ts';
import { PluginAsks } from './asks.ts';
import { PluginStore } from './store.ts';

describe('PluginAbilities', () => {
  let root: string;
  let project: string;
  let outside: string;
  let store: PluginStore;
  let asks: PluginAsks;
  let abilities: PluginAbilities;
  let id: string;
  let work: PluginManifest | undefined;
  let changes: number;

  const save = (list: Ability[]) =>
    store.saveVersion(id, { name: 'Viewer', description: '', abilities: list, commands: {} }, [], '');
  const read = (p: string, source: 'version' | 'work' = 'version') =>
    abilities.call({ pluginId: id, projectId: 'p1', source, call: { op: 'files.read', path: p } });
  // Resolves once an ask is open: the broadcast stub below signals it.
  let askOpened: () => void;
  let opened: Promise<void>;
  const armOpened = () => {
    opened = new Promise<void>((r) => {
      askOpened = r;
    });
  };

  beforeEach(() => {
    root = canonicalPathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-abil-')));
    project = path.join(root, 'project');
    outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(project, 'src', 'app.ts'), 'hello');
    fs.writeFileSync(path.join(project, 'bin.dat'), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    const db = openDb(':memory:');
    migrate(db, null);
    store = new PluginStore(db);
    armOpened();
    asks = new PluginAsks((e) => {
      if (e.type === 'plugin.ask.opened') askOpened();
    });
    work = undefined;
    changes = 0;
    abilities = new PluginAbilities({
      store,
      asks,
      projectPath: (pid) => (pid === 'p1' || pid === 'p2' ? project : undefined),
      workManifest: async () => work,
      onPluginsChanged: () => changes++,
    });
    id = store.create('Viewer', '').id;
    save(['files.read', 'data']);
    store.setGate(id, 'files.read', 'allow', 'person');
    store.setGate(id, 'data', 'allow', 'person');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  describe('paths that escape the project', () => {
    const escapes: string[] = ['../outside/secret.txt', '../x'];
    escapes.push(process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd');
    if (process.platform === 'win32') escapes.push('\\\\server\\share\\x');
    for (const p of escapes) {
      it(`refuses ${p}`, async () => {
        expect(await read(p)).toEqual({ ok: false, error: 'outside the project' });
      });
    }

    it('refuses listing the parent folder', async () => {
      const r = await abilities.call({
        pluginId: id,
        projectId: 'p1',
        source: 'version',
        call: { op: 'files.list', path: '..' },
      });
      expect(r).toEqual({ ok: false, error: 'outside the project' });
    });

    it('refuses a sibling folder whose name starts with the project name', async () => {
      fs.mkdirSync(`${project}-evil`);
      fs.writeFileSync(path.join(`${project}-evil`, 'a.txt'), 'x');
      expect(await read('../project-evil/a.txt')).toEqual({ ok: false, error: 'outside the project' });
    });

    it('refuses a folder link inside the project that points outside', async () => {
      try {
        fs.symlinkSync(outside, path.join(project, 'link'), 'junction');
      } catch {
        return; // links cannot be created here
      }
      expect(await read('link/secret.txt')).toEqual({ ok: false, error: 'outside the project' });
      expect(await read('link/new.txt')).toEqual({ ok: false, error: 'outside the project' });
    });

    it('refuses a file link inside the project that points outside', async () => {
      try {
        fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(project, 'flink.txt'), 'file');
      } catch {
        return; // links cannot be created here
      }
      expect(await read('flink.txt')).toEqual({ ok: false, error: 'outside the project' });
    });
  });

  it('reads text at allow', async () => {
    expect(await read('src/app.ts')).toEqual({ ok: true, result: 'hello' });
  });

  it('returns binary files as base64', async () => {
    expect(await read('bin.dat')).toEqual({
      ok: true,
      result: { base64: Buffer.from([0xff, 0xfe, 0x00, 0x80]).toString('base64') },
    });
  });

  it('lists a folder', async () => {
    const r = await abilities.call({
      pluginId: id,
      projectId: 'p1',
      source: 'version',
      call: { op: 'files.list', path: '.' },
    });
    expect(r).toEqual({
      ok: true,
      result: [
        { name: 'bin.dat', kind: 'file' },
        { name: 'src', kind: 'folder' },
      ],
    });
  });

  it('says not found for a missing file', async () => {
    expect(await read('nope.txt')).toEqual({ ok: false, error: 'not found: nope.txt' });
  });

  it('errors for an unknown plugin or project', async () => {
    const r = await abilities.call({
      pluginId: 'nope',
      projectId: 'p1',
      source: 'version',
      call: { op: 'files.read', path: 'a' },
    });
    expect(r.ok).toBe(false);
    const r2 = await abilities.call({
      pluginId: id,
      projectId: 'zzz',
      source: 'version',
      call: { op: 'files.read', path: 'a' },
    });
    expect(r2.ok).toBe(false);
  });

  describe('gates', () => {
    it('waits at ask until answered, then proceeds', async () => {
      store.setGate(id, 'files.read', 'ask', 'person');
      let done = false;
      const p = read('src/app.ts').then((r) => {
        done = true;
        return r;
      });
      await opened;
      expect(done).toBe(false);
      const [ask] = asks.list();
      expect(ask).toMatchObject({
        pluginId: id,
        pluginName: 'Viewer',
        ability: 'files.read',
        what: 'read src/app.ts',
      });
      asks.answer(ask.id, { allow: true, always: false });
      expect(await p).toEqual({ ok: true, result: 'hello' });
      expect(store.gate(id, 'files.read')).toBe('ask');
    });

    it('answers denied when the person denies', async () => {
      store.setGate(id, 'files.read', 'ask', 'person');
      const p = read('src/app.ts');
      await opened;
      asks.answer(asks.list()[0].id, { allow: false, always: false });
      expect(await p).toEqual({ ok: false, error: 'denied' });
    });

    it('stores allow by person on always and does not ask again', async () => {
      store.setGate(id, 'files.read', 'ask', 'person');
      const p = read('src/app.ts');
      await opened;
      asks.answer(asks.list()[0].id, { allow: true, always: true });
      await p;
      expect(store.gate(id, 'files.read')).toBe('allow');
      expect(await read('src/app.ts')).toEqual({ ok: true, result: 'hello' });
      expect(asks.list()).toEqual([]);
    });

    it('refuses a path outside the project before asking', async () => {
      store.setGate(id, 'files.read', 'ask', 'person');
      expect(await read('../x')).toEqual({ ok: false, error: 'outside the project' });
      const list = await abilities.call({
        pluginId: id,
        projectId: 'p1',
        source: 'version',
        call: { op: 'files.list', path: '..' },
      });
      expect(list).toEqual({ ok: false, error: 'outside the project' });
      expect(asks.list()).toEqual([]);
    });

    it('refuses at block', async () => {
      store.setGate(id, 'files.read', 'block', 'person');
      expect(await read('src/app.ts')).toEqual({
        ok: false,
        error: 'blocked by your setting for files.read',
      });
    });

    it('refuses an undeclared ability', async () => {
      const other = store.create('Other', '').id;
      store.saveVersion(other, { name: 'Other', description: '', abilities: ['data'], commands: {} }, [], '');
      const r = await abilities.call({
        pluginId: other,
        projectId: 'p1',
        source: 'version',
        call: { op: 'files.read', path: 'src/app.ts' },
      });
      expect(r).toEqual({ ok: false, error: 'files.read is not declared' });
    });

    it('says nothing saved yet for a plugin with no version', async () => {
      const fresh = store.create('Fresh', '').id;
      const r = await abilities.call({
        pluginId: fresh,
        projectId: 'p1',
        source: 'version',
        call: { op: 'files.read', path: 'src/app.ts' },
      });
      expect(r).toEqual({ ok: false, error: 'nothing saved yet' });
    });

    it('uses the work folder manifest and stores its defaults', async () => {
      const fresh = store.create('Fresh', '').id;
      work = { name: 'Fresh', description: '', abilities: ['files.read'], commands: {} };
      const r = await abilities.call({
        pluginId: fresh,
        projectId: 'p1',
        source: 'work',
        call: { op: 'files.read', path: 'src/app.ts' },
      });
      expect(r).toEqual({ ok: true, result: 'hello' });
      expect(store.gate(fresh, 'files.read')).toBe('allow');
    });

    it('marks abilities changed, and says so, when the work folder declares a new one after the first save', async () => {
      work = { name: 'Viewer', description: '', abilities: ['files.read', 'data', 'files.write'], commands: {} };
      const r = await abilities.call({ pluginId: id, projectId: 'p1', source: 'work', call: { op: 'data.get', key: 'k' } });
      expect(r).toEqual({ ok: true, result: null });
      expect(store.gate(id, 'files.write')).toBe('ask');
      expect(store.get(id)!.abilitiesChanged).toBe(true);
      expect(changes).toBe(1);
      await abilities.call({ pluginId: id, projectId: 'p1', source: 'work', call: { op: 'data.get', key: 'k' } });
      expect(changes).toBe(1); // nothing new the second time
    });

    it('keeps the defaults of a draft without marking them', async () => {
      const fresh = store.create('Fresh', '').id;
      work = { name: 'Fresh', description: '', abilities: ['data'], commands: {} };
      await abilities.call({ pluginId: fresh, projectId: 'p1', source: 'work', call: { op: 'data.get', key: 'k' } });
      expect(store.gate(fresh, 'data')).toBe('allow');
      expect(store.get(fresh)!.abilitiesChanged).toBe(false);
    });

    it('errors when the work folder has no usable manifest', async () => {
      const r = await read('src/app.ts', 'work');
      expect(r.ok).toBe(false);
    });
  });

  it('says not available yet for abilities of later plans', async () => {
    for (const op of ['files.write', 'commands', 'session']) {
      const r = await abilities.call({
        pluginId: id,
        projectId: 'p1',
        source: 'version',
        call: { op } as unknown as PluginCall,
      });
      expect(r).toEqual({ ok: false, error: 'not available yet' });
    }
  });

  describe('data', () => {
    const set = (project_: string, key: string, value: unknown) =>
      abilities.call({
        pluginId: id,
        projectId: project_,
        source: 'version',
        call: { op: 'data.set', key, value },
      });
    const get = (project_: string, key: string) =>
      abilities.call({ pluginId: id, projectId: project_, source: 'version', call: { op: 'data.get', key } });

    it('round-trips per project', async () => {
      expect(await set('p1', 'k', { a: [1, 2] })).toEqual({ ok: true, result: null });
      expect(await get('p1', 'k')).toEqual({ ok: true, result: { a: [1, 2] } });
      expect(await get('p2', 'k')).toEqual({ ok: true, result: null });
    });

    it('refuses a value over 1 MB serialized', async () => {
      const limit = 1024 * 1024;
      const fits = 'x'.repeat(limit - 2);
      expect((await set('p1', 'k', fits)).ok).toBe(true);
      expect(await set('p1', 'k', `${fits}xx`)).toEqual({ ok: false, error: 'value too large' });
    });

    it('refuses a value that cannot be serialized', async () => {
      const cyc: Record<string, unknown> = {};
      cyc.self = cyc;
      expect(await set('p1', 'k', cyc)).toEqual({ ok: false, error: 'value too large' });
    });
  });
});
