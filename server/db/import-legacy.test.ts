import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpHome } from '../../test/helpers.ts';
import { writeLegacyHome } from '../../test/legacy-fixture.ts';
import { SessionLog } from '../store/session-log.ts';
import { ProjectStore } from '../store/projects.ts';
import { defaultSettings, loadSettings } from '../store/settings.ts';
import { FeatureStore } from '../workflow/store.ts';
import { getMeta, type Db } from './db.ts';
import { ensureImported, formatImportSummary, ImportAbort, importLegacy } from './import-legacy.ts';
import { openStore } from './migrations.ts';

const ROW_TABLES = ['settings', 'projects', 'sessions', 'events', 'features', 'specs', 'tasks', 'reviews'];

function rowCounts(db: Db): Record<string, number> {
  return Object.fromEntries(
    ROW_TABLES.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]),
  );
}

/** Every file under `dir` (except the database) with a hash of its contents. */
async function snapshotFiles(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name.startsWith('sennit.db')) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, file)] = createHash('sha256').update(await fs.readFile(file)).digest('hex');
  }
  return out;
}

describe('importLegacy', () => {
  let home: string;
  let cleanup: () => Promise<void>;
  let db: Db | undefined;
  const logs: SessionLog[] = [];

  beforeEach(async () => {
    ({ dir: home, cleanup } = await tmpHome());
  });
  afterEach(async () => {
    for (const log of logs.splice(0)) await log.close();
    db?.close();
    db = undefined;
    await cleanup();
  });

  const open = () => (db = openStore(home));
  const featureDir = (pid: string, fid: string) => path.join(home, 'projects', pid, 'features', fid);

  it('imports everything', async () => {
    const fx = await writeLegacyHome(home);
    const d = open();
    const summary = await importLegacy(d, home);
    expect(summary).toEqual({
      settings: true, projects: 2, sessions: 2, events: 5, features: 1, specs: 2, tasks: 2, reviews: 2, skipped: [],
    });

    expect(loadSettings(d)).toEqual(fx.settings);
    expect(ProjectStore.load(d).list()).toEqual(fx.projects);
    for (const s of fx.sessions) {
      const log = await SessionLog.open(d, home, s.meta.id);
      logs.push(log);
      expect(log.meta).toEqual(s.meta);
      expect(await log.readAll()).toEqual(s.events);
    }
    const store = new FeatureStore(d);
    const all = await store.loadAll();
    expect(all).toEqual([{ feature: fx.feature.feature, tasks: fx.feature.tasks }]);
    const f = all[0]!.feature;
    expect(await store.readSpec(f, 1)).toBe(fx.feature.specs[1]);
    expect(await store.readSpec(f, 2)).toBe(fx.feature.specs[2]);
    expect(await store.readStart(f)).toBe(fx.feature.start);
    expect(await store.readReviews(f, 't1')).toEqual(fx.feature.reviews.map((r) => r.review));
    expect(await store.readReviews(f, 't2')).toEqual([]);
    expect(getMeta(d, 'imported_at')).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('fills settings defaults the way the old loader did, then validates leniently', async () => {
    const raw = { sleepAfterMinutes: 7, gates: { personal: [{ id: 'builtin:x', tool: 'Bash', action: 'allow' }], projects: {} } };
    await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify(raw));
    const d = open();
    await importLegacy(d, home);
    const got = loadSettings(d);
    expect(got.sleepAfterMinutes).toBe(7);
    expect(got.gates.personal).toEqual([]); // the reserved rule is dropped, as the lenient load did
    expect(got.notifications).toEqual(defaultSettings().notifications);
  });

  it('imports once', async () => {
    await writeLegacyHome(home);
    const d = open();
    const lines: string[] = [];
    expect(await ensureImported(d, home, (l) => lines.push(l))).not.toBeNull();
    const counts = rowCounts(d);
    expect(await ensureImported(d, home, (l) => lines.push(l))).toBeNull();
    expect(rowCounts(d)).toEqual(counts);
    expect(lines).toHaveLength(1);
    // A run that starts after the marker is set writes nothing.
    const again = await importLegacy(d, home);
    expect(again).toEqual({ settings: false, projects: 0, sessions: 0, events: 0, features: 0, specs: 0, tasks: 0, reviews: 0, skipped: [] });
    expect(rowCounts(d)).toEqual(counts);
  });

  it('skips what one item breaks', async () => {
    const fx = await writeLegacyHome(home);
    const s1 = path.join(home, 'sessions', 's-1', 'events.jsonl');
    const e = fx.sessions[0]!.events;
    await fs.writeFile(
      s1,
      [JSON.stringify(e[0]), '{"seq": 2, "at": trunc', '', JSON.stringify(e[1]), JSON.stringify({ ...e[1], at: 'dup' }), JSON.stringify(e[2]), '{"seq":'].join('\n'),
    );
    await fs.mkdir(path.join(home, 'sessions', 's-nometa'), { recursive: true });
    await fs.writeFile(path.join(home, 'sessions', 's-nometa', 'events.jsonl'), '');
    const badReview = path.join(featureDir('p-alpha', 'f-1'), 'reviews', 't2-1-1.json');
    await fs.writeFile(badReview, '{ not json');
    const badFeature = path.join(featureDir('p-alpha', 'f-bad'), 'feature.json');
    await fs.mkdir(path.dirname(badFeature), { recursive: true });
    await fs.writeFile(badFeature, '{ nope');

    const d = open();
    const summary = await importLegacy(d, home);
    const skipped = Object.fromEntries(summary.skipped.map((s) => [s.path, s.reason]));
    expect(Object.keys(skipped).sort()).toEqual(
      [s1, path.join(home, 'sessions', 's-nometa'), badReview, path.dirname(badFeature)].sort(),
    );
    expect(skipped[s1]).toMatch(/2 corrupt lines/);
    expect(skipped[s1]).toMatch(/1 duplicate seq/);
    expect(skipped[path.join(home, 'sessions', 's-nometa')]).toMatch(/meta\.json/);
    expect(skipped[path.dirname(badFeature)]).toMatch(/feature\.json/);

    expect(summary).toMatchObject({ settings: true, projects: 2, sessions: 2, events: 5, features: 1, specs: 2, tasks: 2, reviews: 2 });
    const log = await SessionLog.open(d, home, 's-1');
    logs.push(log);
    expect(await log.readAll()).toEqual(e);
    expect((await new FeatureStore(d).loadAll()).map((x) => x.feature.id)).toEqual(['f-1']);
  });

  it('spec files out of step', async () => {
    const fx = await writeLegacyHome(home);
    const dir = featureDir('p-alpha', 'f-1');
    await fs.writeFile(path.join(dir, 'feature.json'), JSON.stringify({ ...fx.feature.feature, specVersion: 1 }));
    await fs.writeFile(path.join(dir, 'spec.1.md'), 'A');
    await fs.writeFile(path.join(dir, 'spec.md'), 'B');
    const d = open();
    await importLegacy(d, home);
    const store = new FeatureStore(d);
    const feature = (await store.loadAll())[0]!.feature;
    expect(feature.specVersion).toBe(2);
    expect(await store.readSpec(feature, 1)).toBe('A');
    expect(await store.readSpec(feature, 2)).toBe('B');
  });

  for (const name of ['settings.json', 'projects.json']) {
    it(`aborts on a bad ${name}`, async () => {
      await writeLegacyHome(home);
      await fs.writeFile(path.join(home, name), name === 'settings.json' ? JSON.stringify({ sleepAfterMinutes: -1 }) : '[{ broken');
      const d = open();
      const err = await importLegacy(d, home).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ImportAbort);
      expect((err as Error).message).toContain(path.join(home, name));
      expect(Object.values(rowCounts(d)).every((n) => n === 0)).toBe(true);
      expect(getMeta(d, 'imported_at')).toBeUndefined();
    });
  }

  it('aborts on an I/O error instead of skipping the item', async () => {
    await writeLegacyHome(home);
    const events = path.join(home, 'sessions', 's-1', 'events.jsonl');
    await fs.rm(events);
    await fs.mkdir(events); // reading it fails with EISDIR
    const d = open();
    await expect(importLegacy(d, home)).rejects.toMatchObject({ code: 'EISDIR' });
    expect(Object.values(rowCounts(d)).every((n) => n === 0)).toBe(true);
    expect(getMeta(d, 'imported_at')).toBeUndefined();
  });

  it('aborts on an I/O error reading a feature', async () => {
    await writeLegacyHome(home);
    const tasks = path.join(featureDir('p-alpha', 'f-1'), 'tasks.json');
    await fs.rm(tasks);
    await fs.mkdir(tasks);
    const d = open();
    await expect(importLegacy(d, home)).rejects.toMatchObject({ code: 'EISDIR' });
    expect(getMeta(d, 'imported_at')).toBeUndefined();
  });

  it('aborts on settings.json that is not JSON', async () => {
    await fs.writeFile(path.join(home, 'settings.json'), '{ broken');
    const d = open();
    await expect(importLegacy(d, home)).rejects.toThrow(ImportAbort);
    expect(getMeta(d, 'imported_at')).toBeUndefined();
  });

  it('leaves the old files untouched', async () => {
    await writeLegacyHome(home);
    await fs.writeFile(path.join(home, 'sessions', 's-1', 'events.jsonl'), '{"seq":1,"at":"x","event":{}}\n{"seq":'); // truncated last line
    const before = await snapshotFiles(home);
    expect(Object.keys(before).length).toBeGreaterThan(10);
    const d = open();
    await ensureImported(d, home, () => {});
    expect(await snapshotFiles(home)).toEqual(before);
  });

  it('empty home imports nothing and sets the marker', async () => {
    const d = open();
    const lines: string[] = [];
    const summary = await ensureImported(d, home, (l) => lines.push(l));
    expect(summary).toEqual({ settings: false, projects: 0, sessions: 0, events: 0, features: 0, specs: 0, tasks: 0, reviews: 0, skipped: [] });
    expect(lines).toEqual([]);
    expect(Object.values(rowCounts(d)).every((n) => n === 0)).toBe(true);
    expect(getMeta(d, 'imported_at')).toBeDefined();
  });

  it('summarises counts, skips and that the old files stay', () => {
    const text = formatImportSummary(
      { settings: true, projects: 2, sessions: 3, events: 40, features: 1, specs: 2, tasks: 5, reviews: 4, skipped: [{ path: '/h/x', reason: 'bad' }] },
      '/h',
    );
    expect(text).toContain('/h');
    expect(text).toMatch(/3 sessions/);
    expect(text).toMatch(/40 events/);
    expect(text).toContain('/h/x: bad');
    expect(text).toMatch(/untouched/);
    expect(text).toMatch(/delete/);
  });
});
