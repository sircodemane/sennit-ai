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
import { CommandError, PluginCommands } from './commands.ts';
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
  // The commands stand-in records each run and answers with `runError` or a fixed result.
  let ran: { pluginId: string; argv: string[]; cwd: string }[];
  let signals: (AbortSignal | undefined)[];
  let runError: CommandError | undefined;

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
    ran = [];
    signals = [];
    runError = undefined;
    const commands = {
      async run(pluginId: string, argv: string[], cwd: string, signal?: AbortSignal) {
        if (runError) throw runError;
        ran.push({ pluginId, argv, cwd });
        signals.push(signal);
        return { exitCode: 0, stdout: 'ran', stderr: '', truncated: false };
      },
    } as unknown as PluginCommands;
    abilities = new PluginAbilities({
      store,
      asks,
      projectPath: (pid) => (pid === 'p1' || pid === 'p2' ? project : undefined),
      workManifest: async () => work,
      onPluginsChanged: () => changes++,
      commands,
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

  it('says not available yet for a session call', async () => {
    const r = await abilities.call({
      pluginId: id,
      projectId: 'p1',
      source: 'version',
      call: { op: 'session.send', text: 'x' } as unknown as PluginCall,
    });
    expect(r).toEqual({ ok: false, error: 'not available yet' });
  });

  describe('writes', () => {
    const write = (p: string, content: string | { base64: string } = 'text') =>
      abilities.call({ pluginId: id, projectId: 'p1', source: 'version', call: { op: 'files.write', path: p, content } });
    const remove = (p: string) =>
      abilities.call({ pluginId: id, projectId: 'p1', source: 'version', call: { op: 'files.remove', path: p } });
    const link = (target: string, at: string, type: 'junction' | 'file' | 'dir'): boolean => {
      try {
        fs.symlinkSync(target, path.join(project, at), type);
        return true;
      } catch {
        return false; // links cannot be created here
      }
    };

    beforeEach(() => {
      save(['files.read', 'data', 'files.write']);
      store.setGate(id, 'files.write', 'allow', 'person');
      fs.mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
      fs.writeFileSync(path.join(project, '.git', 'config'), 'config');
    });

    describe('refuses before asking, and writes nothing', () => {
      beforeEach(() => store.setGate(id, 'files.write', 'ask', 'person'));
      const rows: [string, string][] = [
        ['../x', 'outside the project'],
        ['../outside/new.txt', 'outside the project'],
        [process.platform === 'win32' ? 'C:\\sennit-abil-x.txt' : '/tmp/sennit-abil-x.txt', 'outside the project'],
        ['.git/hooks/pre-commit', 'Sennit never lets a plugin change anything inside .git'],
        ['.GIT/config', 'Sennit never lets a plugin change anything inside .git'],
        ['src/../.Git/hooks/x', 'Sennit never lets a plugin change anything inside .git'],
        ['.', 'the project folder itself cannot be changed'],
        // Names Windows or HFS+ read as .git; refused the same way on every system.
        ['.git./hooks/x', 'Sennit never lets a plugin change anything inside .git'],
        ['.git::$INDEX_ALLOCATION/hooks/x', 'Sennit never lets a plugin change anything inside .git'],
        ['.g‌it/hooks/x', 'Sennit never lets a plugin change anything inside .git'],
      ];
      for (const [p, error] of rows) {
        it(`write ${p}`, async () => {
          expect(await write(p)).toEqual({ ok: false, error });
          expect(asks.list()).toEqual([]);
        });
        it(`delete ${p}`, async () => {
          expect(await remove(p)).toEqual({ ok: false, error });
          expect(asks.list()).toEqual([]);
        });
      }

      it('leaves .git and the outside as they were', async () => {
        await write('.git/hooks/pre-commit');
        await write('.GIT/config');
        await remove('.git/config');
        await write('../outside/new.txt');
        expect(fs.existsSync(path.join(project, '.git', 'hooks', 'pre-commit'))).toBe(false);
        expect(fs.readFileSync(path.join(project, '.git', 'config'), 'utf8')).toBe('config');
        expect(fs.existsSync(path.join(outside, 'new.txt'))).toBe(false);
      });

      it('refuses content over 512 KB', async () => {
        const big = 'x'.repeat(512 * 1024 + 1);
        expect(await write('big.txt', big)).toEqual({ ok: false, error: 'file too large (512 KB at most)' });
        const bigBytes = { base64: Buffer.alloc(512 * 1024 + 1).toString('base64') };
        expect(await write('big.bin', bigBytes)).toEqual({ ok: false, error: 'file too large (512 KB at most)' });
        expect(asks.list()).toEqual([]);
        expect(fs.existsSync(path.join(project, 'big.txt'))).toBe(false);
      });
    });

    it('refuses writing through a folder link to .git', async () => {
      if (!link(path.join(project, '.git'), 'docs', 'junction')) return;
      expect(await write('docs/hooks/x')).toEqual({ ok: false, error: 'Sennit never lets a plugin change anything inside .git' });
      expect(await remove('docs/config')).toEqual({ ok: false, error: 'Sennit never lets a plugin change anything inside .git' });
      expect(fs.existsSync(path.join(project, '.git', 'hooks', 'x'))).toBe(false);
      expect(fs.readFileSync(path.join(project, '.git', 'config'), 'utf8')).toBe('config');
    });

    it('refuses writing through a folder link that leads outside', async () => {
      if (!link(outside, 'out', 'junction')) return;
      expect(await write('out/new.txt')).toEqual({ ok: false, error: 'outside the project' });
      expect(await remove('out/secret.txt')).toEqual({ ok: false, error: 'outside the project' });
      expect(fs.existsSync(path.join(outside, 'new.txt'))).toBe(false);
      expect(fs.existsSync(path.join(outside, 'secret.txt'))).toBe(true);
    });

    it('refuses a dangling link inside the project that points outside', async () => {
      if (!link(path.join(outside, 'later.txt'), 'dangling.txt', 'file')) return;
      expect(await write('dangling.txt')).toEqual({ ok: false, error: 'dangling.txt is a link; plugins cannot write through links' });
      expect(await remove('dangling.txt')).toEqual({ ok: false, error: 'dangling.txt is a link; plugins cannot write through links' });
      expect(fs.existsSync(path.join(outside, 'later.txt'))).toBe(false);
      expect(fs.lstatSync(path.join(project, 'dangling.txt')).isSymbolicLink()).toBe(true);
    });

    it('refuses a file link that stays inside the project', async () => {
      if (!link(path.join(project, 'src', 'app.ts'), 'alias.ts', 'file')) return;
      expect(await write('alias.ts')).toEqual({ ok: false, error: 'alias.ts is a link; plugins cannot write through links' });
      expect(fs.readFileSync(path.join(project, 'src', 'app.ts'), 'utf8')).toBe('hello');
    });

    // The call's result, or 'asked' when it opens an ask instead (denied, so nothing is left waiting).
    const unasked = (call: Promise<unknown>): Promise<unknown> => {
      armOpened();
      const asked = opened.then(() => {
        for (const a of asks.list()) asks.answer(a.id, { allow: false, always: false });
        return 'asked';
      });
      return Promise.race([call, asked]);
    };

    // A hard link (pnpm links node_modules to its store this way) is the same file under another name, maybe outside.
    it('refuses writing a file with other hard links, before asking; deleting one only removes this name', async () => {
      fs.linkSync(path.join(outside, 'secret.txt'), path.join(project, 'shared.txt'));
      const refusal = { ok: false, error: 'shared.txt has other links; plugins cannot write through links' };
      expect(await write('shared.txt', 'changed')).toEqual(refusal); // at allow
      store.setGate(id, 'files.write', 'ask', 'person');
      expect(await unasked(write('shared.txt', 'changed'))).toEqual(refusal);
      expect(asks.list()).toEqual([]);
      expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
      store.setGate(id, 'files.write', 'allow', 'person');
      expect(await remove('shared.txt')).toEqual({ ok: true, result: null });
      expect(fs.existsSync(path.join(project, 'shared.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    });

    it('refuses writing a file that gained another hard link while the ask waited', async () => {
      store.setGate(id, 'files.write', 'ask', 'person');
      const p = write('late.txt', 'changed');
      await opened;
      fs.linkSync(path.join(outside, 'secret.txt'), path.join(project, 'late.txt'));
      asks.answer(asks.list()[0].id, { allow: true, always: false });
      expect(await p).toEqual({ ok: false, error: 'late.txt has other links; plugins cannot write through links' });
      expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    });

    // A Windows volume with 8.3 names gives .git a short name such as GIT~1; a worktree's or submodule's .git is a file.
    it('refuses a short name of a .git file, before asking', async (ctx) => {
      fs.rmSync(path.join(project, '.git'), { recursive: true });
      fs.writeFileSync(path.join(project, '.git'), 'gitdir: elsewhere');
      if (process.platform !== 'win32' || !fs.existsSync(path.join(project, 'GIT~1'))) return ctx.skip();
      const refusal = { ok: false, error: 'Sennit never lets a plugin change anything inside .git' };
      expect(await write('GIT~1', 'gitdir: evil')).toEqual(refusal); // at allow
      expect(fs.readFileSync(path.join(project, '.git'), 'utf8')).toBe('gitdir: elsewhere');
      expect(await remove('GIT~1')).toEqual(refusal);
      expect(fs.existsSync(path.join(project, '.git'))).toBe(true);
      store.setGate(id, 'files.write', 'ask', 'person');
      expect(await unasked(write('GIT~1', 'gitdir: evil'))).toEqual(refusal);
      expect(await unasked(remove('GIT~1'))).toEqual(refusal);
      expect(asks.list()).toEqual([]);
      expect(fs.readFileSync(path.join(project, '.git'), 'utf8')).toBe('gitdir: elsewhere');
    });

    it('refuses a short name of the .git folder, before asking', async (ctx) => {
      if (process.platform !== 'win32' || !fs.existsSync(path.join(project, 'GIT~1'))) return ctx.skip();
      store.setGate(id, 'files.write', 'ask', 'person');
      const refusal = { ok: false, error: 'Sennit never lets a plugin change anything inside .git' };
      expect(await unasked(write('GIT~1/hooks/x'))).toEqual(refusal);
      expect(await unasked(remove('GIT~1/config'))).toEqual(refusal);
      expect(asks.list()).toEqual([]);
      expect(fs.existsSync(path.join(project, '.git', 'hooks', 'x'))).toBe(false);
      expect(fs.readFileSync(path.join(project, '.git', 'config'), 'utf8')).toBe('config');
    });

    it('writes text, creating the folders it needs', async () => {
      expect(await write('a/b.txt', 'some text')).toEqual({ ok: true, result: null });
      expect(fs.readFileSync(path.join(project, 'a', 'b.txt'), 'utf8')).toBe('some text');
    });

    it('writes bytes given as base64', async () => {
      const bytes = Buffer.from([0xff, 0x00, 0x80, 0x7f]);
      expect(await write('bin/x.dat', { base64: bytes.toString('base64') })).toEqual({ ok: true, result: null });
      expect(fs.readFileSync(path.join(project, 'bin', 'x.dat'))).toEqual(bytes);
    });

    it('writes exactly 512 KB', async () => {
      expect(await write('max.txt', 'x'.repeat(512 * 1024))).toEqual({ ok: true, result: null });
    });

    it('refuses to write over a folder', async () => {
      expect(await write('src')).toEqual({ ok: false, error: 'src is a folder' });
    });

    it('deletes a file, refuses a folder and says not found for a missing one', async () => {
      expect(await remove('src/app.ts')).toEqual({ ok: true, result: null });
      expect(fs.existsSync(path.join(project, 'src', 'app.ts'))).toBe(false);
      expect(await remove('src')).toEqual({ ok: false, error: 'src is a folder' });
      expect(fs.existsSync(path.join(project, 'src'))).toBe(true);
      expect(await remove('nope.txt')).toEqual({ ok: false, error: 'not found: nope.txt' });
    });

    it('asks at the default and waits; deny writes nothing', async () => {
      store.setGate(id, 'files.write', 'ask', 'person');
      const p = write('a/b.txt');
      await opened;
      const [ask] = asks.list();
      expect(ask).toMatchObject({ ability: 'files.write', what: 'write a/b.txt' });
      asks.answer(ask.id, { allow: false, always: false });
      expect(await p).toEqual({ ok: false, error: 'denied' });
      expect(fs.existsSync(path.join(project, 'a'))).toBe(false);
    });

    it('asks before deleting', async () => {
      store.setGate(id, 'files.write', 'ask', 'person');
      const p = remove('src/app.ts');
      await opened;
      const [ask] = asks.list();
      expect(ask).toMatchObject({ ability: 'files.write', what: 'delete src/app.ts' });
      asks.answer(ask.id, { allow: true, always: false });
      expect(await p).toEqual({ ok: true, result: null });
    });

    it('refuses at block', async () => {
      store.setGate(id, 'files.write', 'block', 'person');
      expect(await write('a.txt')).toEqual({ ok: false, error: 'blocked by your setting for files.write' });
      expect(fs.existsSync(path.join(project, 'a.txt'))).toBe(false);
    });

    it('writes nothing when the page closed the plugin while the ask waited', async () => {
      store.setGate(id, 'files.write', 'ask', 'person');
      let open = true;
      const p = abilities.call({
        pluginId: id,
        projectId: 'p1',
        source: 'version',
        call: { op: 'files.write', path: 'a.txt', content: 'x' },
        isOpen: () => open,
      });
      await opened;
      open = false;
      asks.answer(asks.list()[0].id, { allow: true, always: false });
      expect(await p).toEqual({ ok: false, error: 'the plugin is not open in this page' });
      expect(fs.existsSync(path.join(project, 'a.txt'))).toBe(false);
    });
  });

  describe('commands', () => {
    const DIFF = ['git', 'diff', '--no-color', 'main'];
    const saveCommands = (commands: Record<string, string[]>) =>
      store.saveVersion(id, { name: 'Viewer', description: '', abilities: ['files.read', 'data', 'commands'], commands }, [], '');
    const run = (command: string) =>
      abilities.call({ pluginId: id, projectId: 'p1', source: 'version', call: { op: 'run', command } });
    const answerNext = async (a: { allow: boolean; always: boolean }) => {
      await opened;
      const [ask] = asks.list();
      armOpened();
      asks.answer(ask.id, a);
      return ask;
    };

    beforeEach(() => {
      saveCommands({ diff: DIFF });
    });

    it('never starts the command when the page closed the plugin while the ask waited', async () => {
      let open = true;
      const p = abilities.call({ pluginId: id, projectId: 'p1', source: 'version', call: { op: 'run', command: 'diff' }, isOpen: () => open });
      await opened;
      open = false;
      await answerNext({ allow: true, always: false });
      expect(await p).toEqual({ ok: false, error: 'the plugin is not open in this page' });
      expect(ran).toEqual([]);
    });

    it('asks about a new command even at allow; always approves it and sets the gate to allow', async () => {
      store.setGate(id, 'commands', 'allow', 'person');
      const p = run('diff');
      const ask = await answerNext({ allow: true, always: true });
      expect(ask).toMatchObject({ ability: 'commands', what: 'run a new command, diff (git diff --no-color main)' });
      expect(await p).toEqual({ ok: true, result: { exitCode: 0, stdout: 'ran', stderr: '', truncated: false } });
      expect(ran).toEqual([{ pluginId: id, argv: DIFF, cwd: project }]);
      expect(store.isCommandApproved(id, DIFF)).toBe(true);
      expect(store.gate(id, 'commands')).toBe('allow');

      expect((await run('diff')).ok).toBe(true); // approved and allowed: no ask
      expect(asks.list()).toEqual([]);
      expect(ran).toHaveLength(2);
    });

    it('always on a new command at ask sets the gate to allow', async () => {
      const p = run('diff');
      await answerNext({ allow: true, always: true });
      await p;
      expect(store.gate(id, 'commands')).toBe('allow');
      expect(store.isCommandApproved(id, DIFF)).toBe(true);
    });

    it('asks again when a version changes the arguments, and not when it only renames the command', async () => {
      store.setGate(id, 'commands', 'allow', 'person');
      store.approveCommand(id, DIFF);
      saveCommands({ diff: ['git', 'diff', '--no-color', 'dev'] });
      const p = run('diff');
      const ask = await answerNext({ allow: false, always: false });
      expect(ask.what).toBe('run a new command, diff (git diff --no-color dev)');
      expect(await p).toEqual({ ok: false, error: 'denied' });
      expect(ran).toEqual([]);

      saveCommands({ changes: DIFF });
      expect((await run('changes')).ok).toBe(true);
      expect(asks.list()).toEqual([]);
    });

    it('asks every time at ask for an approved command, with its plain copy', async () => {
      store.approveCommand(id, DIFF);
      store.setGate(id, 'commands', 'ask', 'person');
      const p = run('diff');
      const ask = await answerNext({ allow: true, always: false });
      expect(ask.what).toBe('run diff (git diff --no-color main)');
      expect((await p).ok).toBe(true);
      expect(store.gate(id, 'commands')).toBe('ask');
    });

    it('refuses at block without asking, even an approved command', async () => {
      store.approveCommand(id, DIFF);
      store.setGate(id, 'commands', 'block', 'person');
      expect(await run('diff')).toEqual({ ok: false, error: 'blocked by your setting for commands' });
      saveCommands({ diff: DIFF, other: ['node', 'x.js'] });
      expect(await run('other')).toEqual({ ok: false, error: 'blocked by your setting for commands' });
      expect(asks.list()).toEqual([]);
      expect(ran).toEqual([]);
    });

    it('allow once runs the command without approving it', async () => {
      store.setGate(id, 'commands', 'allow', 'person');
      const p = run('diff');
      await answerNext({ allow: true, always: false });
      expect((await p).ok).toBe(true);
      expect(ran).toHaveLength(1);
      expect(store.isCommandApproved(id, DIFF)).toBe(false);
      expect(store.gate(id, 'commands')).toBe('allow');
    });

    it('quotes an argument with a space in the ask', async () => {
      saveCommands({ log: ['git', 'log', '--format=%h %s'] });
      const p = run('log');
      const ask = await answerNext({ allow: false, always: false });
      expect(ask.what).toBe('run a new command, log (git log "--format=%h %s")');
      await p;
    });

    it('refuses a name not in the manifest', async () => {
      store.setGate(id, 'commands', 'allow', 'person');
      expect(await run('x')).toEqual({ ok: false, error: 'no command named "x"' });
      expect(asks.list()).toEqual([]);
    });

    it('refuses when commands is not declared', async () => {
      save(['files.read', 'data']);
      expect(await run('diff')).toEqual({ ok: false, error: 'commands is not declared' });
    });

    it("gives a command's error as the call's error", async () => {
      store.approveCommand(id, DIFF);
      store.setGate(id, 'commands', 'allow', 'person');
      runError = new CommandError('timed out after 60 s');
      expect(await run('diff')).toEqual({ ok: false, error: 'timed out after 60 s' });
    });

    it('passes the call signal to the command', async () => {
      store.approveCommand(id, DIFF);
      store.setGate(id, 'commands', 'allow', 'person');
      const signal = new AbortController().signal;
      await abilities.call({ pluginId: id, projectId: 'p1', source: 'version', call: { op: 'run', command: 'diff' }, signal });
      expect(signals).toEqual([signal]);
    });

    it('runs a real command in the project folder', async () => {
      const real = new PluginCommands();
      abilities = new PluginAbilities({
        store,
        asks,
        projectPath: () => project,
        workManifest: async () => undefined,
        onPluginsChanged: () => {},
        commands: real,
      });
      const argv = [process.execPath, '-e', 'console.log(1)'];
      saveCommands({ one: argv });
      store.approveCommand(id, argv);
      store.setGate(id, 'commands', 'allow', 'person');
      expect(await run('one')).toEqual({ ok: true, result: { exitCode: 0, stdout: '1\n', stderr: '', truncated: false } });
    });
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
