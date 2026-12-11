import { describe, expect, it } from 'vitest'
import type { Feature, Task } from '../../shared/workflow.ts'
import { checkExternal, depState, depStatesFor, dependentsOf, normalizeRemote, placeRequested, sameRepo, type World } from './deps.ts'

const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', order: 1, title: 'Task', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...over,
})
const feat = (id: string, tasks: Task[], title = id === 'up' ? 'Up' : id, over: Partial<Feature> = {}) => ({
  feature: { id, projectId: 'p', title, slug: id, createdAt: '', updatedAt: '', phase: 'running', specVersion: 1, tasksEdited: false, planningSessionIds: [], ...over } as Feature,
  tasks, projectTitle: 'Proj',
})
const world = (...fs: ReturnType<typeof feat>[]): World => new Map(fs.map((f) => [f.feature.id, f]))

describe('depState', () => {
  it('met, waiting and lost', () => {
    const w = world(feat('up', [task({ id: 't1', status: 'approved' }), task({ id: 't2', order: 2, status: 'implementing' }), task({ id: 't3', order: 3, status: 'skipped' })]))
    expect(depState(w, 'up/t1')).toEqual({ state: 'met' })
    expect(depState(w, 'up/t2')).toEqual({ state: 'waiting' })
    expect(depState(w, 'up/t3')).toEqual({ state: 'lost', detail: 'Up · task 3 was skipped' })
    expect(depState(w, 'gone/t1')).toMatchObject({ state: 'lost' })
    expect(depState(w, 'up/t9')).toEqual({ state: 'lost', detail: 'Up no longer has that task' })
  })
  it('names a deleted feature by its title, else says a feature was deleted', () => {
    expect(depState(world(), 'gone/t1', new Map([['gone', 'Gone feature']]))).toEqual({ state: 'lost', detail: 'Gone feature was deleted' })
    expect(depState(world(), 'gone/t1')).toEqual({ state: 'lost', detail: 'A feature this task depended on was deleted.' })
  })
})

describe('depStatesFor', () => {
  it('is keyed by external ref only', () => {
    const w = world(feat('up', [task({ id: 't1', status: 'approved' })]), feat('down', [task({ dependsOn: ['up/t1', 'zz'] })]))
    expect(depStatesFor(w, 'down')).toEqual({ 'up/t1': { state: 'met' } })
  })
  it('names a deleted upstream by its removed title, else by the title its link recorded', () => {
    const link = { ref: 'old/t1', mode: 'stack' as const, commit: 'c', upstreamTitle: 'Old one', upstreamBranch: 'sennit/old' }
    const w = world(feat('down', [task({ dependsOn: ['gone/t1', 'old/t1'], links: [link] })]))
    expect(depStatesFor(w, 'down', new Map([['gone', 'Gone feature']]))).toEqual({
      'gone/t1': { state: 'lost', detail: 'Gone feature was deleted' },
      'old/t1': { state: 'lost', detail: 'Old one was deleted' },
    })
  })
})

describe('dependentsOf', () => {
  it('names dependents', () => {
    const w = world(feat('up', [task({ id: 't1', title: 'Add option' })]), feat('down', [task({ id: 't1', dependsOn: ['up/t1'] })], 'Down'))
    expect(dependentsOf(w, 'up')).toEqual([{ featureId: 'down', taskId: 't1', line: 'Down · task 1 depends on "Add option"' }])
  })
  it('filters by task ids', () => {
    const w = world(feat('up', [task({ id: 't1' }), task({ id: 't2', order: 2 })]), feat('down', [task({ id: 't1', dependsOn: ['up/t2'] })], 'Down'))
    expect(dependentsOf(w, 'up', ['t1'])).toEqual([])
    expect(dependentsOf(w, 'up', ['t2'])).toHaveLength(1)
  })
  it('with open, leaves out dependent tasks already approved or skipped', () => {
    const w = world(feat('up', [task({ id: 't1' })]), feat('down', [
      task({ id: 't1', dependsOn: ['up/t1'], status: 'approved' }),
      task({ id: 't2', order: 2, dependsOn: ['up/t1'], status: 'skipped' }),
      task({ id: 't3', order: 3, dependsOn: ['up/t1'], status: 'blocked' }),
    ], 'Down'))
    expect(dependentsOf(w, 'up')).toHaveLength(3)
    expect(dependentsOf(w, 'up', undefined, { open: true }).map((d) => d.taskId)).toEqual(['t3'])
  })
})

describe('checkExternal', () => {
  it('refuses a feature without a saved plan', () => {
    const w = world(feat('up', [], 'Up', { phase: 'planning' }))
    expect(checkExternal(w, 'down', [task({ dependsOn: ['up/t1'] })])[0]).toContain('has no saved plan yet')
  })
  it('reports unknown feature, unknown task and own feature', () => {
    const w = world(feat('up', [task()]), feat('down', []))
    expect(checkExternal(w, 'down', [task({ dependsOn: ['gone/t1'] })])[0]).toContain("depends on a feature Sennit doesn't have")
    expect(checkExternal(w, 'down', [task({ dependsOn: ['up/t9'] })])[0]).toContain('t9')
    expect(checkExternal(w, 'down', [task({ dependsOn: ['down/t1'] })])[0]).toContain("use the task's own key")
  })
  it('accepts a valid dependency', () => {
    const w = world(feat('up', [task()]), feat('down', []))
    expect(checkExternal(w, 'down', [task({ dependsOn: ['up/t1'] })])).toEqual([])
  })
  it('finds a deadlock through run order (A.t1 needs B.t2 while B.t1 needs A.t2)', () => {
    const w = world(feat('A', [task({ id: 't1' }), task({ id: 't2', order: 2 })]), feat('B', [task({ id: 't1', dependsOn: ['A/t2'] }), task({ id: 't2', order: 2 })]))
    const errs = checkExternal(w, 'A', [task({ id: 't1', dependsOn: ['B/t2'] }), task({ id: 't2', order: 2 })])
    expect(errs.join()).toContain('would wait on each other forever')
    expect(errs.join()).toMatch(/A · task 1 → B · task 2 → B · task 1 → A · task 2 → A · task 1\./)
  })
  it('finds a deadlock through a skipped middle task', () => {
    const w = world(
      feat('A', [task({ id: 't1' }), task({ id: 't2', order: 2, status: 'skipped' }), task({ id: 't3', order: 3 })]),
      feat('B', [task({ id: 't1', dependsOn: ['A/t3'] })]),
    )
    const errs = checkExternal(w, 'A', [task({ id: 't1', dependsOn: ['B/t1'] }), task({ id: 't2', order: 2, status: 'skipped' }), task({ id: 't3', order: 3 })])
    expect(errs.join()).toContain('would wait on each other forever')
  })
  it('reports a missing plan once per feature', () => {
    const w = world(feat('up', [], 'Up', { phase: 'planning' }))
    const errs = checkExternal(w, 'down', [task({ dependsOn: ['up/t1'] }), task({ id: 't2', order: 2, dependsOn: ['up/t2'] })])
    expect(errs.filter((e) => e.includes('has no saved plan yet'))).toHaveLength(1)
  })
  it('checks only refs of open tasks, and with stored tasks only the new or changed refs', () => {
    const w = world(feat('down', []))
    expect(checkExternal(w, 'down', [task({ status: 'approved', dependsOn: ['gone/t1'] }), task({ id: 't2', order: 2, status: 'skipped', dependsOn: ['gone/t2'] })])).toEqual([])
    const stored = [task({ dependsOn: ['gone/t1'] })]
    expect(checkExternal(w, 'down', [task({ dependsOn: ['gone/t1'] })], stored)).toEqual([])
    expect(checkExternal(w, 'down', [task({ dependsOn: ['gone/t1', 'gone/t2'] })], stored)).toHaveLength(1)
    expect(checkExternal(w, 'down', [task({ id: 't2', dependsOn: ['gone/t1'] })], stored)).toHaveLength(1) // another task
  })
  it('ignores order edges to approved tasks', () => {
    const w = world(feat('A', [task({ id: 't1' }), task({ id: 't2', order: 2 })]), feat('B', [task({ id: 't1', dependsOn: ['A/t2'] }), task({ id: 't2', order: 2 })]))
    expect(checkExternal(w, 'A', [task({ id: 't1', status: 'approved', dependsOn: ['B/t2'] }), task({ id: 't2', order: 2 })])).toEqual([])
  })
})

describe('sameRepo', () => {
  it('treats separate checkouts with the same origin as one repo', () => {
    expect(sameRepo({ gitRoot: 'D:/a', url: 'git@github.com:o/r.git' }, { gitRoot: 'D:/b', url: 'https://github.com/o/r' })).toBe(true)
    expect(sameRepo({ gitRoot: 'D:/A', url: undefined }, { gitRoot: 'd:\\a', url: undefined }, 'win32')).toBe(true)
    expect(sameRepo({ gitRoot: 'D:/a', url: undefined }, { gitRoot: 'D:/b', url: undefined })).toBe(false)
    expect(sameRepo({ gitRoot: '/a', url: 'https://github.com/o/r' }, { gitRoot: '/b', url: 'https://github.com/o/other' }, 'linux')).toBe(false)
  })
  it('normalises remotes', () => {
    expect(normalizeRemote('git@GitHub.com:Org/Lib.git')).toBe('github.com/Org/Lib')
    expect(normalizeRemote('https://GitHub.com/Org/Lib/')).toBe('github.com/Org/Lib')
    expect(normalizeRemote('ssh://git@github.com/Org/Lib.git')).toBe('github.com/Org/Lib')
  })
  it('treats Windows drive paths as paths, not scp-like hosts', () => {
    expect(normalizeRemote('D:\\a\\b')).toBe('d:/a/b')
    expect(normalizeRemote('D:/a/b')).toBe('d:/a/b')
    expect(normalizeRemote('d:/a/b.git')).toBe('d:/a/b')
  })
  it('drops a port after a URL scheme', () => {
    expect(normalizeRemote('ssh://git@host:22/x/y.git')).toBe(normalizeRemote('git@host:x/y.git'))
    expect(normalizeRemote('https://Host:8443/x/y')).toBe('host/x/y')
  })
})

describe('placeRequested', () => {
  // Target T: t1 waiting, t2 waiting on R/t2. Requester R: t1 (implementing) will depend on the new task T/t3; t2 waiting.
  const mk = (tTasks: Task[]) => {
    const rTasks = [task({ id: 't1', status: 'implementing', dependsOn: ['T/t3'] }), task({ id: 't2', order: 2 })]
    return world(feat('T', tTasks), feat('R', rTasks))
  }
  const fresh = task({ id: 't3', title: 'Requested', order: 3 })
  it('places a requested task last, or before the first task that would deadlock', () => {
    const current = [task({ id: 't1', title: 'First' }), task({ id: 't2', order: 2, title: 'Second', dependsOn: ['R/t2'] })]
    const r = placeRequested(mk(current), 'T', current, fresh, 'R')
    expect(r).toMatchObject({ position: 2, reason: 'Goes before task 2 "Second": at the end it would wait on R while R waits on it.' })
    expect('tasks' in r && r.tasks.map((t) => [t.id, t.order])).toEqual([['t1', 1], ['t3', 2], ['t2', 3]])
  })
  it('puts it last when nothing deadlocks', () => {
    const current = [task({ id: 't1' }), task({ id: 't2', order: 2 })]
    const r = placeRequested(mk(current), 'T', current, fresh, 'R')
    expect(r).toMatchObject({ position: 3 })
    expect('reason' in r).toBe(false)
  })
  it('never goes before the tasks that have started, and errors when nowhere works', () => {
    const current = [task({ id: 't1', status: 'implementing', dependsOn: ['R/t2'] })]
    expect(placeRequested(mk(current), 'T', current, fresh, 'R')).toEqual({ error: "Sennit can't place this task anywhere without a deadlock." })
  })
})
