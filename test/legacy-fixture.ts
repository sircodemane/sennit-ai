import fs from 'node:fs/promises';
import path from 'node:path';
import type { EventEnvelope, ProjectInfo, Settings } from '../shared/types.ts';
import type { Feature, ReviewRecord, Task } from '../shared/workflow.ts';
import type { SessionMeta } from '../server/store/session-log.ts';
import { defaultSettings } from '../server/store/settings.ts';

export type LegacyFixture = {
  settings: Settings;
  projects: ProjectInfo[];
  sessions: { meta: SessionMeta; events: EventEnvelope[] }[];
  feature: { feature: Feature; tasks: Task[]; start: string; specs: Record<number, string>; reviews: { taskId: string; review: ReviewRecord }[] };
};

async function writeFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

function task(id: string, order: number, status: Task['status']): Task {
  return {
    id, order, title: `Task ${id}`, now: 'now', want: 'want', doneWhen: 'done', areas: ['server'], dependsOn: [],
    status, pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
  };
}

/**
 * Write a home folder in the old file layout, the way the file-store build left it: settings.json, projects.json,
 * two sessions (meta.json + events.jsonl) and one feature with start.md, two spec versions, tasks.json and two reviews.
 */
export async function writeLegacyHome(home: string, opts: { settings?: Settings } = {}): Promise<LegacyFixture> {
  const settings: Settings = opts.settings ?? { ...defaultSettings(), sleepAfterMinutes: 12, appearance: { theme: 'dark', accent: 'iris' } };
  await writeFile(path.join(home, 'settings.json'), json(settings));

  const projects: ProjectInfo[] = [
    { id: 'p-zeta', name: 'zeta', path: path.join(home, 'repos', 'zeta') },
    { id: 'p-alpha', name: 'alpha', path: path.join(home, 'repos', 'alpha'), gitRoot: path.join(home, 'repos', 'alpha'), branch: 'main' },
  ];
  await writeFile(path.join(home, 'projects.json'), json(projects));

  const feature: Feature = {
    id: 'f-1', projectId: 'p-alpha', title: 'Add a thing', slug: 'add-a-thing', createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T11:00:00.000Z', phase: 'plan_review', specVersion: 2, tasksEdited: false,
    requirementsSessionId: 's-2', planningSessionIds: [],
  };

  const sessions: LegacyFixture['sessions'] = [
    {
      meta: {
        id: 's-1', projectId: 'p-zeta', title: 'First', cwd: path.join(home, 'repos', 'zeta'), model: 'opus', permissionMode: 'default',
        claudeSessionId: 'c-1', createdAt: '2026-11-01T09:00:00.000Z', lastActiveAt: '2026-11-01T09:05:00.000Z',
      },
      events: [
        { seq: 1, at: '2026-11-01T09:00:01.000Z', event: { type: 'state', state: 'running' } },
        { seq: 2, at: '2026-11-01T09:00:02.000Z', event: { type: 'state', state: 'idle' } },
        { seq: 3, at: '2026-11-01T09:00:03.000Z', event: { type: 'state', state: 'running' } },
      ],
    },
    {
      meta: {
        id: 's-2', projectId: 'p-alpha', title: 'Requirements', cwd: path.join(home, 'repos', 'alpha'), model: 'sonnet',
        permissionMode: 'default', createdAt: '2026-11-01T10:00:00.000Z', lastActiveAt: '2026-11-01T10:30:00.000Z',
        workflow: { featureId: feature.id, role: 'requirements', kind: 'requirements' },
      },
      events: [
        { seq: 1, at: '2026-11-01T10:00:01.000Z', event: { type: 'state', state: 'running' } },
        { seq: 2, at: '2026-11-01T10:00:02.000Z', event: { type: 'state', state: 'idle' } },
      ],
    },
  ];
  for (const s of sessions) {
    const dir = path.join(home, 'sessions', s.meta.id);
    await writeFile(path.join(dir, 'meta.json'), json(s.meta));
    await writeFile(path.join(dir, 'events.jsonl'), s.events.map((e) => JSON.stringify(e) + '\n').join(''));
    await writeFile(path.join(dir, 'raw.jsonl'), JSON.stringify({ dir: 'in', at: s.meta.createdAt, frame: {} }) + '\n');
  }

  const tasks = [task('t1', 1, 'waiting'), task('t2', 2, 'waiting')];
  const start = 'Please add a thing.\n';
  const specs = { 1: '# Spec v1\n', 2: '# Spec v2\n' };
  const review = (round: number): ReviewRecord => ({
    pass: 1, round, sessionId: `s-r${round}`, result: round === 1 ? 'issues' : 'clean',
    issues: round === 1 ? [{ file: 'a.ts', problem: 'missing test', severity: 'important' }] : [], at: `2026-11-01T12:0${round}:00.000Z`,
  });
  const reviews = [{ taskId: 't1', review: review(1) }, { taskId: 't1', review: review(2) }];
  const dir = path.join(home, 'projects', feature.projectId, 'features', feature.id);
  await writeFile(path.join(dir, 'feature.json'), json(feature));
  await writeFile(path.join(dir, 'tasks.json'), json(tasks));
  await writeFile(path.join(dir, 'start.md'), start);
  await writeFile(path.join(dir, 'spec.1.md'), specs[1]);
  await writeFile(path.join(dir, 'spec.md'), specs[2]);
  for (const r of reviews) await writeFile(path.join(dir, 'reviews', `${r.taskId}-${r.review.pass}-${r.review.round}.json`), json(r.review));

  return { settings, projects, sessions, feature: { feature, tasks, start, specs, reviews } };
}
