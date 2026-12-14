import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatArgv } from '../../shared/plugins.ts';
import type { Ability, PluginCall, PluginManifest } from '../../shared/plugins.ts';
import { openDb } from '../db/db.ts';
import { migrate } from '../db/migrations.ts';
import { canonicalPathSync } from '../paths.ts';
import { PluginAbilities } from './abilities.ts';
import { PluginAsks } from './asks.ts';
import { CommandError, PluginCommands } from './commands.ts';
import { PluginLocks } from './locks.ts';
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
  // The hooks folder stand-in: what `git rev-parse --git-path hooks` would name, and the roots it was asked about.
  let hooksRel: string | null;
  let hooksAsked: string[];
  // A command held open (as if still running) until `hold` settles; `commandStarted` fires as it starts.
  let hold: Promise<void> | undefined;
  let commandStarted: () => void;
  // Called when a call has to wait for the plugin's lock in a project (true: a write or delete waiting).
  let onLockWait: (exclusive: boolean) => void;
  const fakeHooksFolder = async (projectRoot: string) => {
    hooksAsked.push(projectRoot);
    return hooksRel;
  };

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
    hooksRel = null;
    hooksAsked = [];
    hold = undefined;
    commandStarted = () => {};
    onLockWait = () => {};
    const commands = {
      async run(pluginId: string, argv: string[], cwd: string, signal?: AbortSignal) {
        if (runError) throw runError;
        if (hold) {
          commandStarted();
          await hold;
        }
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
      hooksFolder: fakeHooksFolder,
      locks: new PluginLocks((exclusive) => onLockWait(exclusive)),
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
      const ODD_NAME = 'Sennit never lets a plugin use a name with ":" or one ending in a dot or space';
      const DRIVE_OR_ODD = process.platform === 'win32' ? 'outside the project' : ODD_NAME;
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
        // Names Windows reads as another file (an NTFS stream, a dropped trailing dot or space); refused everywhere.
        ['lefthook-local.yml::$DATA', ODD_NAME],
        ['.pre-commit-config.yaml::$DATA', ODD_NAME],
        ['lefthook.yml::$DATA', ODD_NAME],
        ['build.sh::$DATA', ODD_NAME],
        ['notes.txt.', ODD_NAME],
        ['notes.txt ', ODD_NAME],
        ['src./a.txt', ODD_NAME],
        ['src /a.txt', ODD_NAME],
        // A one-letter part before ":" is a drive on Windows, so there it is refused as outside the project first.
        ['x::$INDEX_ALLOCATION/pre-commit', DRIVE_OR_ODD],
        ['a:b.txt', DRIVE_OR_ODD],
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

      it('creates nothing for a stream or trailing-dot name, even at allow', async () => {
        store.setGate(id, 'files.write', 'allow', 'person');
        for (const p of ['lefthook-local.yml::$DATA', 'build.sh::$DATA', 'notes.txt.']) {
          expect(await write(p)).toEqual({ ok: false, error: ODD_NAME });
        }
        expect(await write('x::$INDEX_ALLOCATION/pre-commit')).toEqual({ ok: false, error: DRIVE_OR_ODD });
        for (const p of ['lefthook-local.yml', 'build.sh', 'x', 'notes.txt']) {
          expect(fs.existsSync(path.join(project, p))).toBe(false);
        }
        expect(store.changesAfter(id, 'p1', 0)).toEqual([]);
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

    describe('git hooks', () => {
      const HOOK_DETAIL = 'This file runs when you commit.';

      it('asks before writing .husky/pre-commit even at allow, offering no always; allow once writes it', async () => {
        const p = write('.husky/pre-commit', 'npm test');
        await opened;
        const [ask] = asks.list();
        expect(ask).toMatchObject({
          ability: 'files.write',
          what: 'write .husky/pre-commit',
          detail: HOOK_DETAIL,
          allowAlways: false,
        });
        expect(() => asks.answer(ask.id, { allow: true, always: true })).toThrow();
        asks.answer(ask.id, { allow: true, always: false });
        expect(await p).toEqual({ ok: true, result: null });
        expect(fs.readFileSync(path.join(project, '.husky', 'pre-commit'), 'utf8')).toBe('npm test');
        expect(store.gate(id, 'files.write')).toBe('allow');
      });

      it('asks before writing lefthook.yml, and deny writes nothing', async () => {
        const p = write('lefthook.yml');
        await opened;
        const [ask] = asks.list();
        expect(ask).toMatchObject({ what: 'write lefthook.yml', detail: HOOK_DETAIL, allowAlways: false });
        asks.answer(ask.id, { allow: false, always: false });
        expect(await p).toEqual({ ok: false, error: 'denied' });
        expect(fs.existsSync(path.join(project, 'lefthook.yml'))).toBe(false);
      });

      it('asks before deleting a hook', async () => {
        fs.mkdirSync(path.join(project, '.githooks'));
        fs.writeFileSync(path.join(project, '.githooks', 'pre-push'), 'x');
        const p = remove('.githooks/pre-push');
        await opened;
        const [ask] = asks.list();
        expect(ask).toMatchObject({ what: 'delete .githooks/pre-push', detail: HOOK_DETAIL, allowAlways: false });
        asks.answer(ask.id, { allow: true, always: false });
        expect(await p).toEqual({ ok: true, result: null });
      });

      it('at ask, a hook write opens only the hook ask', async () => {
        store.setGate(id, 'files.write', 'ask', 'person');
        const p = write('.husky/pre-commit');
        await opened;
        expect(asks.list()).toHaveLength(1);
        expect(asks.list()[0]).toMatchObject({ detail: HOOK_DETAIL, allowAlways: false });
        armOpened();
        asks.answer(asks.list()[0].id, { allow: true, always: false });
        expect(await p).toEqual({ ok: true, result: null });
        expect(asks.list()).toEqual([]);
      });

      it('refuses a hook write at block without asking', async () => {
        store.setGate(id, 'files.write', 'block', 'person');
        expect(await write('.husky/pre-commit')).toEqual({ ok: false, error: 'blocked by your setting for files.write' });
        expect(asks.list()).toEqual([]);
        expect(fs.existsSync(path.join(project, '.husky'))).toBe(false);
      });

      it('asks before writing into the folder core.hooksPath names, and only that one', async () => {
        hooksRel = 'hooks';
        const p = write('hooks/pre-commit');
        await opened;
        expect(asks.list()[0]).toMatchObject({ what: 'write hooks/pre-commit', detail: HOOK_DETAIL, allowAlways: false });
        asks.answer(asks.list()[0].id, { allow: false, always: false });
        expect(await p).toEqual({ ok: false, error: 'denied' });
        hooksRel = null;
        expect(await write('hooks/pre-commit')).toEqual({ ok: true, result: null });
      });

      it('asks the hooks folder once per write or delete, and never for a read', async () => {
        await read('src/app.ts');
        expect(hooksAsked).toEqual([]);
        await write('a.txt');
        expect(hooksAsked).toEqual([project]);
        await remove('a.txt');
        expect(hooksAsked).toEqual([project, project]);
      });

      it("writes an ordinary file at allow without asking when the project isn't a git repo", async () => {
        hooksRel = null; // what hooksFolder gives for a folder git doesn't know
        expect(await write('src/a.ts')).toEqual({ ok: true, result: null });
        expect(asks.list()).toEqual([]);
      });

      it('writes an ordinary file when finding the hooks folder fails', async () => {
        abilities = new PluginAbilities({
          store,
          asks,
          projectPath: () => project,
          workManifest: async () => undefined,
          onPluginsChanged: () => {},
          commands: new PluginCommands(),
          hooksFolder: async () => Promise.reject(new Error('git exploded')),
        });
        expect(await write('src/a.ts')).toEqual({ ok: true, result: null });
      });
    });

    describe('what a plugin changed', () => {
      it('records a write and a delete, with whether the path is sensitive', async () => {
        expect(await write('src/a.ts')).toEqual({ ok: true, result: null });
        expect(store.changesAfter(id, 'p1', 0)).toEqual([{ path: 'src/a.ts', sensitive: false }]);
        expect(await write('Makefile')).toEqual({ ok: true, result: null });
        expect(await remove('src/app.ts')).toEqual({ ok: true, result: null });
        expect(store.changesAfter(id, 'p1', 0)).toEqual([
          { path: 'src/a.ts', sensitive: false },
          { path: 'Makefile', sensitive: true },
          { path: 'src/app.ts', sensitive: false },
        ]);
        expect(store.changesAfter(id, 'p2', 0)).toEqual([]);
      });

      it('records the change before the new bytes land', async () => {
        fs.writeFileSync(path.join(project, 'Makefile'), 'old');
        const atRecord: string[] = [];
        const record = store.recordChange.bind(store);
        store.recordChange = (...args) => {
          atRecord.push(fs.readFileSync(path.join(project, 'Makefile'), 'utf8'));
          record(...args);
        };
        expect(await write('Makefile', 'new')).toEqual({ ok: true, result: null });
        expect(atRecord).toEqual(['old']);
        expect(fs.readFileSync(path.join(project, 'Makefile'), 'utf8')).toBe('new');
      });

      it('records a hook write as sensitive', async () => {
        const p = write('.husky/pre-commit');
        await opened;
        asks.answer(asks.list()[0].id, { allow: true, always: false });
        expect(await p).toEqual({ ok: true, result: null });
        expect(store.changesAfter(id, 'p1', 0)).toEqual([{ path: '.husky/pre-commit', sensitive: true }]);
      });

      it("records a file by its name on disk, so another spelling of it is one change", async () => {
        expect(await write('Makefile')).toEqual({ ok: true, result: null });
        expect(await write('./sub/../Makefile')).toEqual({ ok: true, result: null });
        if (process.platform === 'win32') expect(await write('MAKEFILE')).toEqual({ ok: true, result: null });
        expect(store.changesAfter(id, 'p1', 0)).toEqual([{ path: 'Makefile', sensitive: true }]);
      });

      it('records nothing for a refused or denied write', async () => {
        await write('src');
        store.setGate(id, 'files.write', 'ask', 'person');
        const p = write('b.txt');
        await opened;
        asks.answer(asks.list()[0].id, { allow: false, always: false });
        await p;
        expect(store.changesAfter(id, 'p1', 0)).toEqual([]);
      });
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
        hooksFolder: fakeHooksFolder,
      });
      const argv = [process.execPath, '-e', 'console.log(1)'];
      saveCommands({ one: argv });
      store.approveCommand(id, argv);
      store.setGate(id, 'commands', 'allow', 'person');
      expect(await run('one')).toEqual({ ok: true, result: { exitCode: 0, stdout: '1\n', stderr: '', truncated: false } });
    });

    it('a new command and a plain ask carry no detail and offer always', async () => {
      const p = run('diff');
      const ask = await answerNext({ allow: false, always: false });
      expect(ask).toMatchObject({ detail: null, allowAlways: true });
      await p;
    });

    describe('asking again after the plugin changed its files', () => {
      const ASKED_AGAIN = 'It changed these since you last allowed it: ';
      const NODE_DIFF = [process.execPath, '-e', '1'];
      const write = (p: string, projectId = 'p1') =>
        abilities.call({ pluginId: id, projectId, source: 'version', call: { op: 'files.write', path: p, content: 'x' } });
      const runOn = (command: string, projectId: string) =>
        abilities.call({ pluginId: id, projectId, source: 'version', call: { op: 'run', command } });
      // The call's result, or the ask it opened (left open for the test to answer).
      const askedOrRan = async (call: Promise<unknown>) => {
        const asked = opened.then(() => 'asked' as const);
        return Promise.race([call, asked]);
      };
      const setUp = (commands: Record<string, string[]>) => {
        store.saveVersion(
          id,
          { name: 'Viewer', description: '', abilities: ['files.read', 'data', 'files.write', 'commands'], commands },
          [],
          '',
        );
        store.setGate(id, 'files.write', 'allow', 'person');
        store.setGate(id, 'commands', 'allow', 'person');
        for (const argv of Object.values(commands)) store.approveCommand(id, argv);
      };

      it('asks again after a sensitive change, naming it; allow once runs and the next run does not ask', async () => {
        setUp({ diff: NODE_DIFF });
        expect(await run('diff')).toMatchObject({ ok: true });
        expect(await write('Makefile')).toEqual({ ok: true, result: null });
        const p = run('diff');
        const ask = await answerNext({ allow: true, always: false });
        expect(ask).toMatchObject({
          ability: 'commands',
          what: `run diff (${formatArgv(NODE_DIFF)})`,
          detail: `${ASKED_AGAIN}Makefile`,
          allowAlways: true,
        });
        expect(await p).toMatchObject({ ok: true });
        expect(ran).toHaveLength(2);
        expect(await run('diff')).toMatchObject({ ok: true });
        expect(asks.list()).toEqual([]);
        expect(ran).toHaveLength(3);
      });

      it('deny leaves the change unseen: the next run asks again', async () => {
        setUp({ diff: NODE_DIFF });
        await write('build.sh');
        const p = run('diff');
        await answerNext({ allow: false, always: false });
        expect(await p).toEqual({ ok: false, error: 'denied' });
        const again = run('diff');
        const ask = await answerNext({ allow: true, always: true });
        expect(ask.detail).toBe(`${ASKED_AGAIN}build.sh`);
        expect((await again).ok).toBe(true);
        expect(ran).toHaveLength(1);
      });

      it('a change made while the re-ask waits is asked about before the command runs', async () => {
        setUp({ diff: NODE_DIFF });
        await write('Makefile');
        const p = run('diff');
        await opened;
        expect(await write('setup.py')).toEqual({ ok: true, result: null });
        const first = await answerNext({ allow: true, always: false });
        expect(first.detail).toBe(`${ASKED_AGAIN}Makefile`);
        const second = await answerNext({ allow: true, always: false });
        expect(second.detail).toBe(`${ASKED_AGAIN}setup.py`);
        expect((await p).ok).toBe(true);
        expect(ran).toHaveLength(1);
        expect(await askedOrRan(run('diff'))).toMatchObject({ ok: true });
      });

      it('deny on the second ask runs nothing, and only what the first allow saw is marked seen', async () => {
        setUp({ diff: NODE_DIFF });
        await write('Makefile');
        const p = run('diff');
        await opened;
        await write('setup.py');
        await answerNext({ allow: true, always: false });
        await answerNext({ allow: false, always: false });
        expect(await p).toEqual({ ok: false, error: 'denied' });
        expect(ran).toEqual([]);
        const again = run('diff');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}setup.py`);
        await again;
      });

      it("a write waits for the plugin's running command in that project, and the next run asks", async () => {
        setUp({ diff: NODE_DIFF });
        let release!: () => void;
        hold = new Promise<void>((r) => (release = r));
        const started = new Promise<void>((r) => (commandStarted = r));
        const writeWaits = new Promise<void>((r) => (onLockWait = (exclusive) => exclusive && r()));
        const r = run('diff');
        await started;
        const w = write('Makefile');
        await writeWaits;
        expect(fs.existsSync(path.join(project, 'Makefile'))).toBe(false);
        expect(store.changesAfter(id, 'p1', 0)).toEqual([]);
        // Another project's write does not wait for this one's command.
        expect(await write('other.txt', 'p2')).toEqual({ ok: true, result: null });
        release();
        expect((await r).ok).toBe(true);
        expect(await w).toEqual({ ok: true, result: null });
        hold = undefined;
        const again = run('diff');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}Makefile`);
        await again;
      });

      it('a write and a run started together: the command never sees a changed file it was not asked about', async () => {
        setUp({ diff: NODE_DIFF });
        fs.writeFileSync(path.join(project, 'Makefile'), 'old');
        let sawNew: boolean | undefined;
        const asked = opened.then(() => {
          const [ask] = asks.list();
          asks.answer(ask.id, { allow: true, always: false });
          return true;
        });
        let release!: () => void;
        hold = new Promise<void>((r) => (release = r));
        commandStarted = () => {
          sawNew = fs.readFileSync(path.join(project, 'Makefile'), 'utf8') === 'new';
          release();
        };
        const w = abilities.call({
          pluginId: id,
          projectId: 'p1',
          source: 'version',
          call: { op: 'files.write', path: 'Makefile', content: 'new' },
        });
        const r = run('diff');
        expect(await w).toEqual({ ok: true, result: null });
        expect((await r).ok).toBe(true);
        const wasAsked = await Promise.race([asked, Promise.resolve(false)]);
        expect(sawNew === false || wasAsked).toBe(true);
      });

      it('asks again after a hook write for a command such as git commit', async () => {
        setUp({ commit: ['git', 'commit', '-m', 'x'] });
        const w = write('.husky/pre-commit');
        await answerNext({ allow: true, always: false });
        expect(await w).toEqual({ ok: true, result: null });
        const p = run('commit');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}.husky/pre-commit`);
        await p;
      });

      it('matches a command word that names the changed file by another spelling', async () => {
        setUp({ tool: [process.execPath, 'sub/../tool.js', '--flag=x'] });
        await write('tool.js');
        const p = run('tool');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}tool.js`);
        await p;
      });

      it('reads the command words again after an ask: a word that came to name a changed file asks once more', async (ctx) => {
        fs.mkdirSync(path.join(project, 'real'));
        setUp({ tool: [process.execPath, 'link/tool.js'] });
        store.setGate(id, 'commands', 'ask', 'person');
        const p = run('tool');
        await opened;
        expect(await write('real/tool.js')).toEqual({ ok: true, result: null });
        let linked = true;
        try {
          fs.symlinkSync(path.join(project, 'real'), path.join(project, 'link'), 'junction');
        } catch {
          linked = false; // links cannot be created here
        }
        if (!linked) {
          await answerNext({ allow: false, always: false });
          await p;
          return ctx.skip();
        }
        const first = await answerNext({ allow: true, always: false });
        expect(first.detail).toBeNull();
        const second = await answerNext({ allow: false, always: false });
        expect(second.detail).toBe(`${ASKED_AGAIN}real/tool.js`);
        expect(await p).toEqual({ ok: false, error: 'denied' });
        expect(ran).toEqual([]);
      });

      it('reads the command words again after an ask: an 8.3 name that came to exist asks once more', async (ctx) => {
        setUp({ tool: [process.execPath, 'TOOLKI~1.JS'] });
        store.setGate(id, 'commands', 'ask', 'person');
        const p = run('tool');
        await opened;
        expect(await write('toolkit-main.js')).toEqual({ ok: true, result: null });
        if (process.platform !== 'win32' || !fs.existsSync(path.join(project, 'TOOLKI~1.JS'))) {
          await answerNext({ allow: false, always: false });
          await p;
          return ctx.skip();
        }
        await answerNext({ allow: true, always: false });
        const second = await answerNext({ allow: false, always: false });
        expect(second.detail).toBe(`${ASKED_AGAIN}toolkit-main.js`);
        expect(await p).toEqual({ ok: false, error: 'denied' });
        expect(ran).toEqual([]);
      });

      it('matches a command word given as the 8.3 short name of the changed file', async (ctx) => {
        fs.writeFileSync(path.join(project, 'toolkit-main.js'), 'x');
        if (process.platform !== 'win32' || !fs.existsSync(path.join(project, 'TOOLKI~1.JS'))) return ctx.skip();
        setUp({ tool: [process.execPath, 'TOOLKI~1.JS'] });
        await write('toolkit-main.js');
        const p = run('tool');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}toolkit-main.js`);
        await p;
      });

      for (const spelled of ['tool.js.', 'tool.js ', 'sub/.\\tool.js. .']) {
        it(`asks after a rewrite of tool.js for the word ${JSON.stringify(spelled)} (Windows drops trailing dots and spaces)`, async (ctx) => {
          if (process.platform !== 'win32') return ctx.skip();
          setUp({ tool: [process.execPath, spelled] });
          await write(spelled.startsWith('sub') ? 'sub/tool.js' : 'tool.js');
          const p = run('tool');
          const ask = await answerNext({ allow: false, always: false });
          expect(ask.detail).toBe(`${ASKED_AGAIN}${spelled.startsWith('sub') ? 'sub/tool.js' : 'tool.js'}`);
          await p;
        });
      }

      it('lists a sensitive change even after more than 10 named decoys', async () => {
        const decoys = Array.from({ length: 10 }, (_, i) => `d${i}.js`);
        setUp({ tool: [process.execPath, ...decoys] });
        for (const d of decoys) await write(d);
        await write('Makefile');
        const p = run('tool');
        const ask = await answerNext({ allow: false, always: false });
        expect(ask.detail).toContain('Makefile');
        expect(ask.detail).toContain('d8.js');
        expect(ask.detail).not.toContain('d9.js');
        expect(ask.detail).toMatch(/, and 1 more$/);
        await p;
      });

      it('does not ask after an ordinary source change the command does not name', async () => {
        setUp({ diff: NODE_DIFF });
        await write('src/a.ts');
        expect(await askedOrRan(run('diff'))).toMatchObject({ ok: true });
      });

      it('asks after any change for a command that runs project code', async () => {
        setUp({ test: ['npm', 'test'] });
        await write('src/a.ts');
        const p = run('test');
        const ask = await answerNext({ allow: true, always: false });
        expect(ask.detail).toBe(`${ASKED_AGAIN}src/a.ts`);
        expect((await p).ok).toBe(true);
        expect(ran.map((r) => r.argv)).toEqual([['npm', 'test']]);
      });

      it('asks after a change to a file the command names', async () => {
        setUp({ tool: [process.execPath, 'tool.js'] });
        await write('tool.js');
        const p = run('tool');
        const ask = await answerNext({ allow: false, always: false });
        expect(ask.detail).toBe(`${ASKED_AGAIN}tool.js`);
        await p;
      });

      it('matches a command part given as an absolute path inside the project', async () => {
        const program = path.join(project, 'tools', 'run.js');
        setUp({ tool: [process.execPath, path.join(project, 'tool.js')], own: [program] });
        await write('tool.js');
        await write('tools/run.js');
        const p = run('tool');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}tool.js`);
        await p;
        const q = run('own');
        expect((await answerNext({ allow: false, always: false })).detail).toBe(`${ASKED_AGAIN}tools/run.js`);
        await q;
      });

      it("a change on one project never asks again on another, and allowing there doesn't mark it seen", async () => {
        setUp({ diff: NODE_DIFF });
        await write('Makefile', 'p2');
        expect(await askedOrRan(runOn('diff', 'p1'))).toMatchObject({ ok: true });
        const p = runOn('diff', 'p2');
        expect((await answerNext({ allow: true, always: false })).detail).toBe(`${ASKED_AGAIN}Makefile`);
        expect((await p).ok).toBe(true);
        expect(await askedOrRan(runOn('diff', 'p2'))).toMatchObject({ ok: true });
      });

      it('lists at most 10 changed files, then how many more', async () => {
        setUp({ test: ['npm', 'test'] });
        for (let i = 1; i <= 12; i++) await write(`src/f${i}.ts`);
        const p = run('test');
        const ask = await answerNext({ allow: false, always: false });
        const ten = Array.from({ length: 10 }, (_, i) => `src/f${i + 1}.ts`).join(', ');
        expect(ask.detail).toBe(`${ASKED_AGAIN}${ten}, and 2 more`);
        await p;
      });

      it('at block, refuses without asking even after a change', async () => {
        setUp({ diff: NODE_DIFF });
        await write('Makefile');
        store.setGate(id, 'commands', 'block', 'person');
        expect(await run('diff')).toEqual({ ok: false, error: 'blocked by your setting for commands' });
        expect(asks.list()).toEqual([]);
      });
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
