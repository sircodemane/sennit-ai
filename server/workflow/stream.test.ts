import { describe, expect, it } from 'vitest'
import type { Feature, MessageBody, StreamMessage, Task } from '../../shared/workflow.ts'
import type { World } from './deps.ts'
import { areaMatches, assessFor, messageLine, overlapsFor, planDiff, recipientsOf, trailOf } from './stream.ts'

const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', order: 1, title: 'Task', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...over,
})
const feat = (id: string, tasks: Task[], over: Partial<Feature> = {}) => ({
  feature: { id, projectId: 'p', title: id, slug: id, createdAt: '', updatedAt: '', phase: 'running', specVersion: 1, tasksEdited: false, planningSessionIds: [], ...over } as Feature,
  tasks, projectTitle: 'Proj',
})
const world = (...fs: ReturnType<typeof feat>[]): World => new Map(fs.map((f) => [f.feature.id, f]))
const approvedBody: MessageBody = { kind: 'approved', taskId: 't1', taskTitle: 'Add option', summary: 'done', files: ['a.ts'] }
const msg = (body: MessageBody, over: Partial<StreamMessage> = {}): StreamMessage => ({ id: 1, at: '', from: { featureId: 'A', title: 'Alpha' }, trail: ['A'], body, ...over })

const w = world(
  feat('A', [task({ id: 't1' })]),
  feat('B', [task({ id: 't1', dependsOn: ['A/t1'] })]),
  feat('C', [task({ dependsOn: ['A/t1'] })], { phase: 'plan_review' }),
)

describe('routing', () => {
  it('routes approved work to dependents, assessing only running features with open tasks', () => {
    expect(recipientsOf(w, 'A', { kind: 'announce', summary: 's' }, ['A'])).toEqual([{ featureId: 'B', assess: 'pending' }, { featureId: 'C', assess: 'none' }])
    expect(recipientsOf(w, 'A', approvedBody, ['A'])).toEqual([{ featureId: 'B', assess: 'none' }, { featureId: 'C', assess: 'none' }])
    expect(recipientsOf(w, 'A', { kind: 'overlap', taskId: 't1', taskTitle: 'x', files: [], matches: [] }, ['A'])).toEqual([])
  })
  it('lists a dependent once even when several tasks depend on the sender', () => {
    const two = world(feat('A', [task()]), feat('B', [task({ id: 't1', dependsOn: ['A/t1'] }), task({ id: 't2', order: 2, dependsOn: ['A/t1'] })]))
    expect(recipientsOf(two, 'A', { kind: 'plan_changed', added: [], removed: [], edited: [] }, ['A'])).toEqual([{ featureId: 'B', assess: 'pending' }])
  })
  it('never assesses a feature already in the trail (Review Focus 2)', () => {
    expect(assessFor(w.get('B')!, 'plan_changed', ['B', 'A'])).toBe('none')
  })
  it('assesses by kind and phase', () => {
    const r = (phase: Feature['phase'], tasks: Task[] = [task()]) => feat('R', tasks, { phase })
    for (const p of ['plan_review', 'preparing', 'running', 'done'] as const) expect(assessFor(r(p), 'task_request', [])).toBe('pending')
    expect(assessFor(r('planning'), 'task_request', [])).toBe('none')
    expect(assessFor(r('running', [task({ status: 'approved' }), task({ id: 't2', status: 'skipped' })]), 'announce', [])).toBe('none')
    expect(assessFor(r('running'), 'overlap', [])).toBe('pending')
    expect(assessFor(r('done'), 'announce', [])).toBe('none')
    expect(assessFor(r('running'), 'approved', [])).toBe('none')
  })
  it('collects the union of trails in first-seen order', () => {
    expect(trailOf([msg(approvedBody, { trail: ['A', 'B'] }), msg(approvedBody, { trail: ['C', 'A'] })])).toEqual(['A', 'B', 'C'])
  })
})

describe('areaMatches', () => {
  it('matches areas to files loosely, and case-insensitively on Windows', () => {
    expect(areaMatches('server/api (the routes)', 'server/api/routes.ts')).toBe(true)
    expect(areaMatches('`go.mod`', 'go.mod')).toBe(true)
    expect(areaMatches('web/src/*.tsx', 'web/src/App.tsx')).toBe(true)
    expect(areaMatches('web/src/*.tsx', 'web/src/a/App.tsx')).toBe(false)
    expect(areaMatches('Server\\API', 'server/api/x.ts', 'win32')).toBe(true)
    expect(areaMatches('Server/API', 'server/api/x.ts', 'linux')).toBe(false)
    expect(areaMatches('the login flow', 'login.ts')).toBe(false)
  })
  it('strips quotes, a trailing line number and a trailing slash; a bare name matches any folder', () => {
    expect(areaMatches('"src/a.ts:42"', 'src/a.ts')).toBe(true)
    expect(areaMatches('src/lib/', 'src/lib/x.ts')).toBe(true)
    expect(areaMatches('package.json', 'apps/web/package.json')).toBe(true)
    expect(areaMatches('src/package.json', 'apps/src/package.json')).toBe(false)
    expect(areaMatches('server/api', 'server/apiary/x.ts')).toBe(false)
  })
})

describe('overlapsFor', () => {
  it('finds overlaps in the same repo only, skipping done features and the approved message recipients', () => {
    const wo = world(
      feat('S', []),
      feat('X', [task({ id: 't1', title: 'Routes', areas: ['server/api'] }), task({ id: 't2', order: 2, title: 'Other', areas: ['web/'] }), task({ id: 't3', order: 3, title: 'Old', status: 'approved', areas: ['server/api'] })]),
      feat('Y', [task({ areas: ['server/api'] })], { phase: 'done' }),
      feat('Z', [task({ areas: ['server/api'] })]),
      feat('K', [task({ areas: ['server/api'] })]),
      feat('R', [task({ areas: ['server/api'] })]),
      feat('N', [task({ areas: ['docs'] })]),
    )
    const r = overlapsFor(wo, 'S', ['server/api/a.ts', 'server/other.ts', 'web/x.ts'], {
      sameRepo: (_a, b) => b !== 'K',
      changed: new Map([['X', ['server/other.ts']]]),
      skip: new Set(['R']),
    })
    expect(r).toEqual([
      { featureId: 'X', files: ['server/api/a.ts', 'server/other.ts', 'web/x.ts'], matches: ['task 1 "Routes" plans server/api', 'task 2 "Other" plans web/', 'already changed server/other.ts'] },
      { featureId: 'Z', files: ['server/api/a.ts'], matches: ['task 1 "Task" plans server/api'] },
    ])
  })
})

describe('planDiff', () => {
  it('diffs plans by text, not status', () => {
    const before = [task({ id: 't1', title: 'One' }), task({ id: 't2', title: 'Two' }), task({ id: 't3', title: 'Three' })]
    expect(planDiff(before, before.map((t) => ({ ...t, status: 'approved' as const })))).toEqual({ added: [], removed: [], edited: [] })
    const after = [task({ id: 't1', title: 'One v2' }), task({ id: 't2', title: 'Two', want: 'other' }), task({ id: 't4', title: 'Four' })]
    expect(planDiff(before, after)).toEqual({ added: ['Four'], removed: ['Three'], edited: ['One v2', 'Two'] })
    expect(planDiff([task({ title: 'One' })], [task({ title: 'One', dependsOn: ['X/t1'] })]).edited).toEqual(['One'])
  })
})

describe('messageLine', () => {
  it('renders each message kind on one line', () => {
    expect(messageLine(msg(approvedBody))).toBe('Alpha (feature A) approved task "Add option": done (files: a.ts)')
    expect(messageLine(msg({ ...approvedBody, files: [] }))).toBe('Alpha (feature A) approved task "Add option": done (files: none)')
    expect(messageLine(msg({ kind: 'plan_changed', added: ['N'], removed: ['R'], edited: ['E'] }))).toBe('Alpha (feature A) changed its plan: added "N"; removed "R"; edited "E"')
    expect(messageLine(msg({ kind: 'plan_changed', added: [], removed: ['R'], edited: [], }))).toBe('Alpha (feature A) changed its plan: removed "R"')
    expect(messageLine(msg({ kind: 'plan_changed', added: [], removed: [], edited: [], specVersion: 3 }))).toBe('Alpha (feature A) saved spec version 3.')
    expect(messageLine(msg({ kind: 'announce', summary: 'heads up' }))).toBe('Alpha (feature A): heads up')
    expect(messageLine(msg({ kind: 'task_request', requestId: 'r', fromTaskId: 't1', task: { title: 'T', now: '', want: '', doneWhen: '', areas: [] }, why: 'need it' }))).toBe('Alpha (feature A) requests a task, "T": need it')
    expect(messageLine(msg({ kind: 'overlap', taskId: 't1', taskTitle: 'Add option', files: ['a.ts', 'b.ts'], matches: ['m1', 'm2'] }))).toBe('Alpha (feature A) approved "Add option", which changed files your work touches: a.ts, b.ts (m1; m2)')
  })
})
