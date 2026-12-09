import fs from 'node:fs/promises';
import path from 'node:path';
import type { EventEnvelope, ProjectInfo, Settings } from '../../shared/types.ts';
import type { Feature, ReviewRecord, Task } from '../../shared/workflow.ts';
import { readJson } from '../store/json-file.ts';
import { writeProjectRows } from '../store/projects.ts';
import { insertEventRows, insertSessionRow, type SessionMeta } from '../store/session-log.ts';
import { saveSettings, validateSettings, withDefaults } from '../store/settings.ts';
import { insertReviewRow, insertSpecRow, writeFeatureRows } from '../workflow/store.ts';
import { getMeta, setMeta, transaction, type Db } from './db.ts';

/*
 * The one-time import of the old file store (settings.json, projects.json, sessions/<id>/, projects/<pid>/features/<fid>/).
 * It reads everything first, then writes it in one transaction with the `imported_at` marker. It only ever reads under
 * `home`: the old files stay as the person's backup, and Sennit never reads them again once the marker is set.
 */

export type ImportSummary = {
  settings: boolean;
  projects: number;
  sessions: number;
  events: number;
  features: number;
  specs: number;
  tasks: number;
  reviews: number;
  skipped: { path: string; reason: string }[];
};

/** A problem that stops the whole import (the old build refused to start on it too). The message names the file. */
export class ImportAbort extends Error {
  readonly file: string;
  constructor(file: string, message: string) {
    super(message);
    this.name = 'ImportAbort';
    this.file = file;
  }
}

const MARKER = 'imported_at';

type ReadFeature = { feature: Feature; tasks: Task[]; start: string; specs: Map<number, string>; reviews: { taskId: string; review: ReviewRecord }[] };
type ReadStore = {
  settings?: Settings;
  projects: ProjectInfo[];
  sessions: { meta: SessionMeta; events: EventEnvelope[] }[];
  features: ReadFeature[];
  skipped: ImportSummary['skipped'];
};

function emptySummary(): ImportSummary {
  return { settings: false, projects: 0, sessions: 0, events: 0, features: 0, specs: 0, tasks: 0, reviews: 0, skipped: [] };
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const hasStrings = (x: Record<string, unknown>, keys: string[]) => keys.every((k) => typeof x[k] === 'string');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Only a bad file is an item to skip. An I/O error (EACCES, EBUSY, EPERM, EISDIR...) aborts the import instead, so a file
 * that was briefly locked is read on the next start rather than lost for good once the marker is set.
 */
function skipUnlessIo(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && code !== 'ENOENT') throw err;
  return message(err);
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

async function readJsonOrAbort<T>(file: string, fallback: T): Promise<T> {
  try {
    return await readJson<T>(file, fallback);
  } catch (err) {
    throw new ImportAbort(file, message(err));
  }
}

async function readSettings(home: string): Promise<Settings | undefined> {
  const file = path.join(home, 'settings.json');
  const raw = await readJsonOrAbort<unknown>(file, undefined);
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new ImportAbort(file, `The settings in ${file} are not valid: Settings must be an object`);
  try {
    // As the old loader did: the defaults fill in what the file leaves out, then a lenient check.
    return validateSettings(withDefaults(raw as Partial<Settings>), { lenient: true });
  } catch (err) {
    throw new ImportAbort(file, `The settings in ${file} are not valid: ${message(err)}`);
  }
}

async function readProjects(home: string, skipped: ReadStore['skipped']): Promise<ProjectInfo[]> {
  const file = path.join(home, 'projects.json');
  const raw = await readJsonOrAbort<unknown>(file, []);
  if (!Array.isArray(raw)) throw new ImportAbort(file, `${file} is not a list of projects`);
  const out: ProjectInfo[] = [];
  raw.forEach((p, i) => {
    if (!isObject(p) || !hasStrings(p, ['id', 'name', 'path'])) skipped.push({ path: `${file}[${i}]`, reason: 'not a project (needs an id, a name and a path)' });
    else if (out.some((q) => q.id === p.id)) skipped.push({ path: `${file}[${i}]`, reason: `a second project with id ${p.id as string}` });
    else out.push(p as ProjectInfo);
  });
  return out;
}

/** As the old `parseLines`: blank lines are skipped, a corrupt line is skipped (and counted here); the first of a seq wins. */
function parseEvents(text: string): { events: EventEnvelope[]; corrupt: number; duplicate: number } {
  const events: EventEnvelope[] = [];
  const seen = new Set<number>();
  let corrupt = 0;
  let duplicate = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      corrupt++;
      continue;
    }
    if (!isObject(e) || !Number.isInteger(e.seq) || typeof e.at !== 'string' || !isObject(e.event)) {
      corrupt++;
      continue;
    }
    if (seen.has(e.seq as number)) {
      duplicate++;
      continue;
    }
    seen.add(e.seq as number);
    events.push(e as EventEnvelope);
  }
  return { events, corrupt, duplicate };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function readSessions(home: string, skipped: ReadStore['skipped']): Promise<ReadStore['sessions']> {
  const root = path.join(home, 'sessions');
  const out: ReadStore['sessions'] = [];
  for (const id of await listDirs(root)) {
    const dir = path.join(root, id);
    try {
      const meta = await readJson<unknown>(path.join(dir, 'meta.json'), undefined);
      if (meta === undefined) throw new Error('it has no meta.json');
      if (!isObject(meta) || !hasStrings(meta, ['id', 'projectId', 'createdAt', 'lastActiveAt'])) {
        throw new Error('its meta.json is not a session record');
      }
      if (out.some((s) => s.meta.id === meta.id)) throw new Error(`another folder already holds session ${meta.id as string}`);
      const eventsFile = path.join(dir, 'events.jsonl');
      const { events, corrupt, duplicate } = parseEvents((await readText(eventsFile)) ?? '');
      if (corrupt || duplicate) {
        const parts = [corrupt && plural(corrupt, 'corrupt line', 'corrupt lines'), duplicate && plural(duplicate, 'duplicate seq', 'duplicate seqs')];
        skipped.push({ path: eventsFile, reason: `skipped ${parts.filter(Boolean).join(' and ')}` });
      }
      out.push({ meta: meta as SessionMeta, events });
    } catch (err) {
      skipped.push({ path: dir, reason: `session skipped: ${skipUnlessIo(err)}` });
    }
  }
  return out;
}

const SPEC_FILE = /^spec\.(\d+)\.md$/;
const REVIEW_FILE = /^.+-\d+-\d+\.json$/;

async function readReviewFiles(dir: string, tasks: Task[], skipped: ReadStore['skipped']): Promise<ReadFeature['reviews']> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const out: ReadFeature['reviews'] = [];
  const claimed = new Set<string>();
  for (const t of tasks) {
    // The old `readReviews` filter: `<taskId>-<pass>-<round>.json`.
    const prefix = `${t.id}-`;
    for (const n of names.filter((n) => n.startsWith(prefix) && /^\d+-\d+\.json$/.test(n.slice(prefix.length)))) {
      claimed.add(n);
      const file = path.join(dir, n);
      let review: unknown;
      try {
        review = JSON.parse((await fs.readFile(file, 'utf8')));
      } catch (err) {
        skipped.push({ path: file, reason: `review skipped: ${skipUnlessIo(err)}` });
        continue;
      }
      if (!isObject(review) || !Number.isInteger(review.pass) || !Number.isInteger(review.round)) {
        skipped.push({ path: file, reason: 'review skipped: not a review record' });
        continue;
      }
      out.push({ taskId: t.id, review: review as ReviewRecord });
    }
  }
  for (const n of names) {
    if (!claimed.has(n) && REVIEW_FILE.test(n)) skipped.push({ path: path.join(dir, n), reason: 'review skipped: no task in tasks.json has it' });
  }
  return out;
}

async function readFeature(dir: string, skipped: ReadStore['skipped']): Promise<ReadFeature> {
  const raw = await readJson<unknown>(path.join(dir, 'feature.json'), undefined);
  if (raw === undefined) throw new Error('it has no feature.json');
  if (!isObject(raw) || !hasStrings(raw, ['id', 'projectId', 'slug', 'phase', 'createdAt', 'updatedAt']) || !Number.isInteger(raw.specVersion)) {
    throw new Error('its feature.json is not a feature record');
  }
  let feature = raw as Feature;
  const tasks = await readJson<unknown>(path.join(dir, 'tasks.json'), []);
  if (!Array.isArray(tasks) || !tasks.every((t) => isObject(t) && hasStrings(t, ['id', 'status']))) {
    throw new Error('its tasks.json is not a list of tasks');
  }
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length) throw new Error('its tasks.json has two tasks with the same id');
  const start = (await readText(path.join(dir, 'start.md'))) ?? '';

  const specs = new Map<number, string>();
  const names = await fs.readdir(dir);
  for (const n of names) {
    const m = SPEC_FILE.exec(n);
    if (m) specs.set(Number(m[1]), await fs.readFile(path.join(dir, n), 'utf8'));
  }
  const current = await readText(path.join(dir, 'spec.md'));
  if (current !== undefined) {
    // spec.md is the feature's current version, unless a crash left it one ahead of feature.json (its number already
    // taken by a numbered file): then it is the next version, and the feature moves up to it.
    let v = feature.specVersion;
    while (specs.has(v)) v++;
    specs.set(v, current);
    if (v !== feature.specVersion) feature = { ...feature, specVersion: v };
  }
  const reviews = await readReviewFiles(path.join(dir, 'reviews'), tasks as Task[], skipped);
  return { feature, tasks: tasks as Task[], start, specs, reviews };
}

async function readFeatures(home: string, skipped: ReadStore['skipped']): Promise<ReadFeature[]> {
  const root = path.join(home, 'projects');
  const out: ReadFeature[] = [];
  for (const pid of await listDirs(root)) {
    const featuresRoot = path.join(root, pid, 'features');
    for (const fid of await listDirs(featuresRoot)) {
      const dir = path.join(featuresRoot, fid);
      // Item-level skips found while reading a feature only count if the feature itself is kept.
      const local: ReadStore['skipped'] = [];
      try {
        const f = await readFeature(dir, local);
        if (out.some((x) => x.feature.id === f.feature.id)) throw new Error(`another folder already holds feature ${f.feature.id}`);
        out.push(f);
        skipped.push(...local);
      } catch (err) {
        skipped.push({ path: dir, reason: `feature skipped: ${skipUnlessIo(err)}` });
      }
    }
  }
  return out;
}

async function readStore(home: string): Promise<ReadStore> {
  const skipped: ReadStore['skipped'] = [];
  const settings = await readSettings(home);
  const projects = await readProjects(home, skipped);
  const sessions = await readSessions(home, skipped);
  const features = await readFeatures(home, skipped);
  return { ...(settings ? { settings } : {}), projects, sessions, features, skipped };
}

/**
 * Read the old layout under `home` and write it all to `db` in one transaction, with the `imported_at` marker. If the
 * marker is already set when the transaction starts (another start got there first), it writes nothing.
 */
export async function importLegacy(db: Db, home: string): Promise<ImportSummary> {
  const read = await readStore(home);
  return transaction(db, () => {
    const s = emptySummary();
    if (getMeta(db, MARKER) !== undefined) return s;
    if (read.settings) {
      saveSettings(db, read.settings);
      s.settings = true;
    }
    writeProjectRows(db, read.projects);
    s.projects = read.projects.length;
    for (const { meta, events } of read.sessions) {
      insertSessionRow(db, meta);
      insertEventRows(db, meta.id, events);
      s.sessions++;
      s.events += events.length;
    }
    for (const f of read.features) {
      writeFeatureRows(db, f.feature, f.tasks, f.start);
      for (const [version, markdown] of f.specs) insertSpecRow(db, f.feature.id, version, markdown);
      for (const r of f.reviews) insertReviewRow(db, f.feature.id, r.taskId, r.review);
      s.features++;
      s.specs += f.specs.size;
      s.tasks += f.tasks.length;
      s.reviews += f.reviews.length;
    }
    s.skipped = read.skipped;
    setMeta(db, MARKER, new Date().toISOString());
    return s;
  });
}

function foundAnything(s: ImportSummary): boolean {
  return s.settings || s.projects + s.sessions + s.features > 0 || s.skipped.length > 0;
}

/** What the import brought across. `dryRun` (import-check): what it would bring, and that nothing was changed. */
export function formatImportSummary(s: ImportSummary, home: string, opts: { dryRun?: boolean } = {}): string {
  const dry = opts.dryRun === true;
  const lines = [
    dry ? `Sennit would import your existing data from ${home} into its database:` : `Sennit imported your existing data from ${home} into its database:`,
    `  settings: ${s.settings ? (dry ? 'would be imported' : 'imported') : 'none found (using the defaults)'}`,
    `  ${plural(s.projects, 'project', 'projects')}`,
    `  ${plural(s.sessions, 'session', 'sessions')} with ${plural(s.events, 'event', 'events')}`,
    `  ${plural(s.features, 'feature', 'features')} with ${plural(s.specs, 'spec version', 'spec versions')}, ${plural(s.tasks, 'task', 'tasks')} and ${plural(s.reviews, 'review', 'reviews')}`,
  ];
  if (s.skipped.length) {
    lines.push(`${dry ? 'Would skip' : 'Skipped'} ${plural(s.skipped.length, 'item', 'items')}:`);
    for (const k of s.skipped) lines.push(`  ${k.path}: ${k.reason}`);
  }
  if (dry) {
    lines.push(`This was a dry run. Nothing was changed; ${home} is as it was.`);
    return lines.join('\n');
  }
  lines.push(
    `The old files (settings.json, projects.json, each session's meta.json and events.jsonl, and the projects folder) were left untouched. ` +
      `Sennit no longer reads them; you can delete them once you're happy everything came across.`,
  );
  return lines.join('\n');
}

/** Import the old layout unless that was done already (`null`). The summary is logged only if anything was found. */
export async function ensureImported(db: Db, home: string, log: (line: string) => void = console.log): Promise<ImportSummary | null> {
  if (getMeta(db, MARKER) !== undefined) return null;
  const summary = await importLegacy(db, home);
  if (foundAnything(summary)) log(formatImportSummary(summary, home));
  return summary;
}
