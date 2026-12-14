import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PluginManifest } from '../../shared/plugins.ts';
import { tmpHome } from '../../test/helpers.ts';
import { openDb, type Db } from '../db/db.ts';
import { migrate, openStore } from '../db/migrations.ts';
import { PluginStore } from './store.ts';

const manifest = (abilities: PluginManifest['abilities'] = []): PluginManifest => ({
  name: 'Diff viewer',
  description: 'shows diffs',
  abilities,
  commands: {},
});
const file = (path: string, text: string) => ({ path, base64: Buffer.from(text).toString('base64') });

describe('PluginStore', () => {
  let db: Db;
  let store: PluginStore;
  beforeEach(() => {
    db = openDb(':memory:');
    migrate(db, null);
    store = new PluginStore(db);
  });

  it('creates a plugin with no current version', () => {
    const p = store.create('Diff viewer', 'shows diffs');
    expect(store.get(p.id)).toMatchObject({ name: 'Diff viewer', currentVersion: null, abilities: [], work: null });
    expect(store.get('nope')).toBeUndefined();
    expect(store.list().map((x) => x.id)).toEqual([p.id]);
  });

  it('saves versions in order and makes the newest current', () => {
    const p = store.create('a', '');
    expect(store.saveVersion(p.id, manifest(), [file('index.html', 'one')], 'first')).toBe(1);
    expect(store.saveVersion(p.id, manifest(), [file('index.html', 'two')], 'second')).toBe(2);
    expect(store.get(p.id)!.currentVersion).toBe(2);
    expect(store.versions(p.id).map((v) => [v.number, v.note])).toEqual([[2, 'second'], [1, 'first']]);
    store.setCurrent(p.id, 1);
    expect(store.get(p.id)!.currentVersion).toBe(1);
  });

  it('round-trips binary content byte for byte', () => {
    const p = store.create('a', '');
    const bytes = Buffer.from([0, 255, 1, 254, 128, 10, 13]);
    store.saveVersion(p.id, manifest(), [{ path: 'img.bin', base64: bytes.toString('base64') }], '');
    const [f] = store.files(p.id, 1);
    expect(f!.path).toBe('img.bin');
    expect(Buffer.from(f!.base64, 'base64').equals(bytes)).toBe(true);
  });

  it('reads the manifest of a version and reports the current version abilities', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, manifest(['files.read']), [], '');
    expect(store.manifestOf(p.id, 1).abilities).toEqual(['files.read']);
    expect(store.get(p.id)!.abilities).toEqual(['files.read']);
    expect(store.versions(p.id)[0]!.abilities).toEqual(['files.read']);
  });

  it('lists the current version commands, none approved yet, and defaults a stored manifest without commands', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, { ...manifest(['commands']), commands: { diff: ['git', 'diff'] } }, [], '');
    expect(store.get(p.id)!.commands).toEqual([{ name: 'diff', argv: ['git', 'diff'], approved: false }]);
    // A version saved by plan 1 has no commands key at all.
    const old = JSON.stringify({ name: 'a', description: '', abilities: [] });
    db.prepare('UPDATE plugin_versions SET manifest = ? WHERE plugin_id = ? AND number = 1').run(old, p.id);
    expect(store.manifestOf(p.id, 1).commands).toEqual({});
    expect(store.get(p.id)!.commands).toEqual([]);
  });

  it('refuses to make a missing version current', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, manifest(), [], '');
    expect(() => store.setCurrent(p.id, 5)).toThrow('no version 5');
    expect(store.get(p.id)!.currentVersion).toBe(1);
  });

  it('writes no gate rows when saving a version', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, manifest(['files.read']), [], '');
    expect(store.gate(p.id, 'files.read')).toBeUndefined();
  });

  it('sets and reads gates', () => {
    const p = store.create('a', '');
    store.setGate(p.id, 'commands', 'ask', 'default');
    store.setGate(p.id, 'commands', 'allow', 'person');
    expect(store.gate(p.id, 'commands')).toBe('allow');
    expect(store.get(p.id)!.gates).toEqual({ commands: 'allow' });
  });

  it('tracks abilities-changed and the work holder', () => {
    const p = store.create('a', '');
    store.markAbilitiesChanged(p.id, true);
    expect(store.get(p.id)!.abilitiesChanged).toBe(true);
    store.markAbilitiesChanged(p.id, false);
    expect(store.get(p.id)!.abilitiesChanged).toBe(false);
    expect(store.work(p.id)).toBeUndefined();
    store.setWork(p.id, { holderSessionId: 's1', baseVersion: 3 });
    expect(store.work(p.id)).toEqual({ holderSessionId: 's1', baseVersion: 3 });
    expect(store.get(p.id)!.work).toEqual({ holderSessionId: 's1', baseVersion: 3 });
    store.releaseWork(p.id);
    expect(store.work(p.id)).toBeUndefined();
    expect(store.get(p.id)!.work).toBeNull();
  });

  it('keeps the base of the work folder when it is released', () => {
    const p = store.create('a', '');
    expect(store.workBase(p.id)).toBeNull();
    store.setWork(p.id, { holderSessionId: 's1', baseVersion: 3 });
    store.releaseWork(p.id);
    expect(store.workBase(p.id)).toBe(3);
  });

  it('keeps data per project', () => {
    const p = store.create('a', '');
    store.dataSet(p.id, 'A', 'k', { n: 1 });
    expect(store.dataGet(p.id, 'A', 'k')).toEqual({ n: 1 });
    expect(store.dataGet(p.id, 'B', 'k')).toBeUndefined();
    store.dataSet(p.id, 'A', 'k', [2]);
    expect(store.dataGet(p.id, 'A', 'k')).toEqual([2]);
  });

  it('remove cascades to every table', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, manifest(['data']), [file('index.html', 'x')], '');
    store.dataSet(p.id, 'A', 'k', 1);
    store.approveCommand(p.id, ['git', 'diff']);
    store.recordChange(p.id, 'A', 'tool.js', false);
    store.markCommandAllowed(p.id, 'A', ['git', 'diff'], 1);
    store.remove(p.id);
    for (const t of ['plugins', 'plugin_versions', 'plugin_files', 'plugin_gates', 'plugin_data', 'plugin_commands', 'plugin_changes', 'plugin_command_allows']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    }
  });

  it('keeps change numbers rising when another plugin is removed between an allow and a write', () => {
    const a = store.create('a', '');
    const b = store.create('b', '');
    store.recordChange(a.id, 'P', 'one.js', false);
    store.recordChange(a.id, 'P', 'two.js', false);
    const allowedAt = store.latestChangeSeq();
    store.markCommandAllowed(b.id, 'P', ['node', 'x.js'], allowedAt);
    store.remove(a.id);
    store.recordChange(b.id, 'P', '.git/hooks/pre-commit', true);
    expect(store.latestChangeSeq()).toBeGreaterThan(allowedAt);
    expect(store.changesAfter(b.id, 'P', store.commandAllowedAt(b.id, 'P', ['node', 'x.js']))).toEqual([
      { path: '.git/hooks/pre-commit', sensitive: true },
    ]);
  });

  it('remembers an approved command by its program and arguments', () => {
    const p = store.create('a', '');
    expect(store.isCommandApproved(p.id, ['git', 'diff'])).toBe(false);
    store.approveCommand(p.id, ['git', 'diff']);
    store.approveCommand(p.id, ['git', 'diff']);
    expect(store.isCommandApproved(p.id, ['git', 'diff'])).toBe(true);
    expect(store.isCommandApproved(p.id, ['git', 'diff', 'main'])).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM plugin_commands').get()).toEqual({ n: 1 });
  });

  it('lists the current version commands with whether each is approved', () => {
    const p = store.create('a', '');
    store.saveVersion(p.id, { ...manifest(['commands']), commands: { diff: ['git', 'diff'], log: ['git', 'log'] } }, [], '');
    store.approveCommand(p.id, ['git', 'diff']);
    expect(store.get(p.id)!.commands).toEqual([
      { name: 'diff', argv: ['git', 'diff'], approved: true },
      { name: 'log', argv: ['git', 'log'], approved: false },
    ]);
  });
});

describe('PluginStore changes and allows', () => {
  let db: Db;
  let store: PluginStore;
  beforeEach(() => {
    db = openDb(':memory:');
    migrate(db, null);
    store = new PluginStore(db);
  });

  it('numbers each recorded change one after the last, across plugins', () => {
    const a = store.create('a', '');
    const b = store.create('b', '');
    expect(store.latestChangeSeq()).toBe(0);
    store.recordChange(a.id, 'A', 'one.js', false);
    store.recordChange(b.id, 'A', 'two.js', true);
    expect(store.latestChangeSeq()).toBe(2);
    expect(store.changesAfter(a.id, 'A', 0)).toEqual([{ path: 'one.js', sensitive: false }]);
    expect(store.changesAfter(b.id, 'A', 0)).toEqual([{ path: 'two.js', sensitive: true }]);
  });

  it('moves a path to the end when it is written again, and keeps one row per path', () => {
    const p = store.create('a', '');
    store.recordChange(p.id, 'A', 'one.js', false);
    store.recordChange(p.id, 'A', 'two.js', false);
    store.recordChange(p.id, 'A', 'one.js', true);
    expect(store.changesAfter(p.id, 'A', 0)).toEqual([
      { path: 'two.js', sensitive: false },
      { path: 'one.js', sensitive: true },
    ]);
    expect(store.latestChangeSeq()).toBe(3);
    expect(store.changesAfter(p.id, 'A', 2).map((c) => c.path)).toEqual(['one.js']);
  });

  it('keeps projects apart', () => {
    const p = store.create('a', '');
    store.recordChange(p.id, 'A', 'one.js', false);
    store.recordChange(p.id, 'B', 'two.js', false);
    expect(store.changesAfter(p.id, 'A', 0).map((c) => c.path)).toEqual(['one.js']);
    expect(store.changesAfter(p.id, 'B', 0).map((c) => c.path)).toEqual(['two.js']);
    expect(store.changesAfter(p.id, 'A', 1)).toEqual([]);
  });

  it('remembers when a command was last allowed, per project', () => {
    const p = store.create('a', '');
    expect(store.commandAllowedAt(p.id, 'A', ['git', 'diff'])).toBe(0);
    store.markCommandAllowed(p.id, 'B', ['git', 'diff'], 5);
    expect(store.commandAllowedAt(p.id, 'A', ['git', 'diff'])).toBe(0);
    expect(store.commandAllowedAt(p.id, 'B', ['git', 'diff'])).toBe(5);
    expect(store.commandAllowedAt(p.id, 'B', ['git', 'log'])).toBe(0);
    store.markCommandAllowed(p.id, 'B', ['git', 'diff'], 7);
    expect(store.commandAllowedAt(p.id, 'B', ['git', 'diff'])).toBe(7);
  });

  it('never lowers the seq a command was allowed at', () => {
    const p = store.create('a', '');
    store.markCommandAllowed(p.id, 'B', ['git', 'diff'], 9);
    store.markCommandAllowed(p.id, 'B', ['git', 'diff'], 4);
    expect(store.commandAllowedAt(p.id, 'B', ['git', 'diff'])).toBe(9);
  });
});

describe('PluginStore on a database file', () => {
  let home: Awaited<ReturnType<typeof tmpHome>>;
  beforeEach(async () => {
    home = await tmpHome();
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it('still returns the changes and allows after the database is reopened', () => {
    let db = openStore(home.dir);
    let id: string;
    try {
      const store = new PluginStore(db);
      id = store.create('a', '').id;
      store.recordChange(id, 'A', 'tool.js', false);
      store.markCommandAllowed(id, 'A', ['node', 'tool.js'], 0);
    } finally {
      db.close();
    }
    db = openStore(home.dir);
    try {
      const store = new PluginStore(db);
      expect(store.changesAfter(id, 'A', 0)).toEqual([{ path: 'tool.js', sensitive: false }]);
      expect(store.commandAllowedAt(id, 'A', ['node', 'tool.js'])).toBe(0);
      expect(store.latestChangeSeq()).toBe(1);
      store.recordChange(id, 'A', 'other.js', false);
      expect(store.latestChangeSeq()).toBe(2);
    } finally {
      db.close();
    }
  });
});
