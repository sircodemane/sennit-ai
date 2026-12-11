import { describe, expect, it } from 'vitest'
import type { Task, TaskEdit } from '../../shared/workflow.ts'
import { editTasks, patchTasks, seqOf, validatePlan, type PlannedTask } from './tasks.ts'

const planned = (over: Partial<PlannedTask> = {}): PlannedTask => ({ key: 'a', title: 'A', now: 'n', want: 'w', doneWhen: 'd', ...over })
it('builds tasks with Sennit ids and mapped dependencies', () => {
  const r = validatePlan([planned({ key: 'x' }), planned({ key: 'y', title: 'B', dependsOn: ['x'] })])
  expect(r).toMatchObject({ ok: true, tasks: [{ id: 't1', order: 1, status: 'waiting', pass: 1, round: 0 }, { id: 't2', dependsOn: ['t1'] }] })
})
it('collects every error', () => {
  const r = validatePlan([planned({ key: 'x', want: '' }), planned({ key: 'x', dependsOn: ['nope'] })])
  expect(r.ok).toBe(false)
  expect((r as { errors: string[] }).errors).toEqual(expect.arrayContaining([
    expect.stringMatching(/Task 1 .*want/), expect.stringMatching(/duplicate key "x"/i), expect.stringMatching(/"nope"/),
  ]))
})
it('rejects a dependency on a later task (and so any cycle)', () => {
  const r = validatePlan([planned({ key: 'a', dependsOn: ['b'] }), planned({ key: 'b', title: 'B' })])
  expect(r).toMatchObject({ ok: false, errors: [expect.stringMatching(/does not come before it/)] })
})
it('rejects an empty plan', () => expect(validatePlan([])).toEqual({ ok: false, errors: ['Give at least one task.'] }))
it('rejects over-long fields and too many tasks', () => {
  expect(validatePlan([planned({ title: 'x'.repeat(201) })])).toMatchObject({ ok: false })
  expect(validatePlan([planned({ want: 'x'.repeat(4001) })])).toMatchObject({ ok: false })
  expect(validatePlan(Array.from({ length: 51 }, (_, i) => planned({ key: `k${i}` })))).toMatchObject({ ok: false })
})

describe('editTasks', () => {
  const base = () => (validatePlan([planned({ key: 'a' }), planned({ key: 'b', title: 'B' }), planned({ key: 'c', title: 'C' })]) as { tasks: Task[] }).tasks
  const asEdit = (t: Task): TaskEdit => ({ id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen, areas: t.areas, dependsOn: t.dependsOn })
  it('reorders, edits, deletes waiting tasks and adds new ones', () => {
    const [a, b, c] = base()
    const r = editTasks([a, b, c], [asEdit(a), { ...asEdit(c), title: 'C2' }, { title: 'New', now: 'n', want: 'w', doneWhen: 'd' }])
    expect(r).toMatchObject({ ok: true, tasks: [{ id: 't1', order: 1 }, { id: 't3', title: 'C2', order: 2 }, { id: 't4', order: 3, status: 'waiting' }] })
  })
  it('keeps locked tasks as they are and first', () => {
    const [a, b] = base()
    a.status = 'approved'
    expect(editTasks([a, b], [asEdit(b), asEdit(a)])).toMatchObject({ ok: false })
    expect(editTasks([a, b], [{ ...asEdit(a), want: 'changed' }, asEdit(b)])).toMatchObject({ ok: false, errors: [expect.stringMatching(/locked/)] })
  })
  it('lets you change the text of the task that needs you, keeping its run record', () => {
    const [a, b] = base()
    a.status = 'needs_you'; a.startCommit = 'abc'
    expect(editTasks([a, b], [{ ...asEdit(a), want: 'clearer' }, asEdit(b)])).toMatchObject({ ok: true, tasks: [{ want: 'clearer', status: 'needs_you', startCommit: 'abc' }, {}] })
  })
  it('rejects deleting a locked task', () => {
    const [a, b] = base()
    a.status = 'approved'
    expect(editTasks([a, b], [asEdit(b)])).toMatchObject({ ok: false })
  })
  it('rejects duplicate ids', () => {
    const [a, b] = base()
    expect(editTasks([a, b], [asEdit(a), asEdit(a)])).toMatchObject({ ok: false, errors: [expect.stringMatching(/repeats id/)] })
  })
  it('rejects unknown ids', () => {
    const [a] = base()
    expect(editTasks([a], [{ ...asEdit(a), id: 't9' }])).toMatchObject({ ok: false })
  })
})

describe('stable ids and qualified refs', () => {
  it('numbers a re-plan after the feature’s last task number', () => {
    const r = validatePlan([planned()], { seq: 4 })
    expect(r).toMatchObject({ ok: true, seq: 5 })
    expect(r.ok && r.tasks[0].id).toBe('t5')
  })
  it('keeps qualified refs to other features as given', () => {
    const r = validatePlan([planned({ dependsOn: ['f-up/t3'] })])
    expect(r.ok && r.tasks[0].dependsOn).toEqual(['f-up/t3'])
  })
  it('still rejects an unknown local key', () => {
    expect(validatePlan([planned({ dependsOn: ['zz'] })])).toEqual({ ok: false, errors: ['Task 1 "A" depends on "zz", which no task has.'] })
  })
  it('edits continue numbering from seq and keep external refs', () => {
    const cur = (validatePlan([planned()], { seq: 1 }) as { tasks: Task[] }).tasks
    const r = editTasks(cur, [{ id: 't2', title: 'T', now: 'n', want: 'w', doneWhen: 'd', dependsOn: ['f-up/t1'] }, { title: 'New', now: 'n', want: 'w', doneWhen: 'd' }], { seq: 7 })
    expect(r.ok && r.tasks.map((t) => t.id)).toEqual(['t2', 't8'])
    expect(r.ok && r.seq).toBe(8)
    expect(r.ok && r.tasks[0].dependsOn).toEqual(['f-up/t1'])
  })
  it('seqOf is taskSeq or the highest t<n>', () => {
    const tasks = (validatePlan([planned(), planned({ key: 'b' })]) as { tasks: Task[] }).tasks
    expect(seqOf({}, tasks)).toBe(2)
    expect(seqOf({ taskSeq: 9 }, tasks)).toBe(9)
  })
})

describe('patchTasks', () => {
  const t = (over: Partial<Task> = {}): Task => ({ id: 't1', order: 1, title: 'A', now: 'n', want: 'w', doneWhen: 'd', areas: ['x'], dependsOn: [], status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...over })
  it('patches waiting tasks and refuses started ones', () => {
    expect(patchTasks([t({ id: 't1', status: 'implementing', title: 'A' })], [{ id: 't1', now: 'x' }])).toEqual({ ok: false, errors: ['Task "A" has started; this suggestion is out of date.'] })
    expect(patchTasks([t()], [{ id: 't9', now: 'x' }])).toEqual({ ok: false, errors: ['There is no task t9.'] })
  })
  it('returns the whole list as edits with the patched fields overlaid, ids kept', () => {
    const r = patchTasks([t(), t({ id: 't2', order: 2, title: 'B', status: 'blocked', testFirst: 'tf' })], [{ id: 't2', now: 'new', dependsOn: ['t1'] }])
    expect(r).toEqual({ ok: true, edits: [
      { id: 't1', title: 'A', now: 'n', want: 'w', doneWhen: 'd', areas: ['x'], dependsOn: [] },
      { id: 't2', title: 'B', now: 'new', want: 'w', doneWhen: 'd', testFirst: 'tf', areas: ['x'], dependsOn: ['t1'] },
    ] })
  })
})
