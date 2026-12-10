import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types'
import { clearedIds, listBackgroundTasks } from './backgroundTasks'

let n = 0
const env = (event: NormalizedEvent): EventEnvelope => ({ seq: ++n, at: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`, event })
const bg = (...tasks: { id: string; description?: string; kind?: string; parentTaskId?: string; subagentType?: string }[]) =>
  env({ type: 'background', tasks: tasks.map((t) => ({ description: t.id, ...t })) } as NormalizedEvent)
const task = (taskId: string, status: string, extra: Record<string, unknown> = {}) =>
  env({ type: 'task', taskId, status, ...extra } as NormalizedEvent)
const cleared = () => env({ type: 'tasks.cleared' } as NormalizedEvent)
const clearedLive = (live: string[]) => env({ type: 'tasks.cleared', live } as NormalizedEvent)
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

describe('listBackgroundTasks', () => {
  it('lists only ids that appeared in a background event', () => {
    const list = listBackgroundTasks([task('ghost', 'started'), bg({ id: 'a' })], [{ id: 'a', ambient: false }])
    expect(ids(list.running)).toEqual(['a'])
    expect(list.finished).toEqual([])
  })

  it('kind comes from the start, not the notification', () => {
    const events = [bg({ id: 'a', kind: 'local_bash' }), task('a', 'completed', { kind: 'notification' })]
    expect(listBackgroundTasks(events, []).finished[0].kind).toBe('local_bash')
    const late = [bg({ id: 'b' }), task('b', 'started', { kind: 'local_agent' }), task('b', 'completed', { kind: 'x' })]
    expect(listBackgroundTasks(late, []).finished[0].kind).toBe('local_agent')
  })

  it('running exactly when live; ambient comes from live and groups watching', () => {
    const events = [bg({ id: 'a' }, { id: 'w' })]
    const list = listBackgroundTasks(events, [{ id: 'a', ambient: false }, { id: 'w', ambient: true }])
    expect(ids(list.running)).toEqual(['a'])
    expect(ids(list.watching)).toEqual(['w'])
    expect(list.watching[0]).toMatchObject({ status: 'running', ambient: true })
  })

  it('takes the last end status when not live', () => {
    const events = [bg({ id: 'a' }, { id: 'b' }), task('a', 'failed'), task('b', 'stopped')]
    const list = listBackgroundTasks(events, [])
    expect(list.finished.map((r) => [r.id, r.status]).sort()).toEqual([['a', 'failed'], ['b', 'stopped']])
  })

  it('a task with no end and no live id after a restart is stopped, not running', () => {
    const list = listBackgroundTasks([bg({ id: 'a' }), task('a', 'progress')], [])
    expect(list.running).toEqual([])
    expect(list.finished[0].status).toBe('stopped')
  })

  it('orders running by start and finished newest end first', () => {
    const events = [bg({ id: 'a' }), bg({ id: 'a' }, { id: 'b' }), bg({ id: 'a' }, { id: 'b' }, { id: 'c' }), task('c', 'completed'), task('b', 'completed')]
    const live = [{ id: 'b', ambient: false }, { id: 'a', ambient: false }]
    expect(ids(listBackgroundTasks(events, live).running)).toEqual(['a', 'b'])
    expect(ids(listBackgroundTasks(events, []).finished)).toEqual(['b', 'c', 'a'])
  })

  it('a nested task is listed with its parentTaskId', () => {
    const events = [bg({ id: 'p', kind: 'local_agent' }, { id: 'c', parentTaskId: 'p', subagentType: 'Explore' })]
    const row = listBackgroundTasks(events, [{ id: 'c', ambient: false }]).running[0]
    expect(row).toMatchObject({ id: 'c', parentTaskId: 'p', subagentType: 'Explore' })
  })

  it('agent tasks have no output; shells and unknown kinds do', () => {
    const events = [
      bg({ id: 'ag', kind: 'local_agent' }, { id: 'wf', kind: 'local_workflow' }, { id: 'sh', kind: 'local_bash' }, { id: 'un' }, { id: 'tu' }),
      task('tu', 'started', { toolUseId: 't1' }),
    ]
    const live = ['ag', 'wf', 'sh', 'un', 'tu'].map((id) => ({ id, ambient: false }))
    const by = Object.fromEntries(listBackgroundTasks(events, live).running.map((r) => [r.id, r]))
    expect([by.ag.hasOutput, by.wf.hasOutput, by.sh.hasOutput, by.un.hasOutput, by.tu.hasOutput]).toEqual([false, false, true, true, false])
    expect(by.tu.toolUseId).toBe('t1')
  })

  it('startedAt is the first envelope naming the task', () => {
    const e1 = task('a', 'started')
    const e2 = bg({ id: 'a' })
    expect(listBackgroundTasks([e1, e2], [{ id: 'a', ambient: false }]).running[0].startedAt).toBe(e1.at)
  })

  it('Clear keeps a running task and lets a later finish show', () => {
    const events = [bg({ id: 'done' }, { id: 'run' }), task('done', 'completed'), cleared()]
    const live = [{ id: 'run', ambient: false }]
    let list = listBackgroundTasks(events, live)
    expect(ids(list.running)).toEqual(['run'])
    expect(list.finished).toEqual([])
    events.push(task('run', 'completed'))
    list = listBackgroundTasks(events, [])
    expect(ids(list.finished)).toEqual(['run'])
  })
})

describe('clearedIds', () => {
  it('is empty without a marker', () => {
    expect(clearedIds([bg({ id: 'a' }), task('a', 'completed')]).size).toBe(0)
  })

  it('includes tasks ended before the marker, by end event or absence from a later set', () => {
    const events = [bg({ id: 'a' }, { id: 'b' }, { id: 'c' }), task('a', 'completed', { toolUseId: 'tu-a' }), bg({ id: 'c' }), cleared(), task('c', 'completed')]
    expect([...clearedIds(events)].sort()).toEqual(['a', 'b', 'tu-a'])
  })

  it('Clear removes a task orphaned by an exit before the marker', () => {
    const exited = env({ type: 'session.exited', code: 1, reason: 'crash' } as NormalizedEvent)
    const events = [
      bg({ id: 'a' }),
      env({ type: 'tool.call', id: 'ag', name: 'Agent', input: {} } as NormalizedEvent),
      exited,
      cleared(),
    ]
    expect([...clearedIds(events)].sort()).toEqual(['a', 'ag'])
    expect(listBackgroundTasks(events, []).finished).toEqual([])
    const later = [bg({ id: 'a' }), cleared(), exited]
    expect(clearedIds(later).size).toBe(0)
  })

  it('clears an agent whose end frame lacks toolUseId', () => {
    const events = [
      env({ type: 'tool.call', id: 'ag', name: 'Agent', input: {} } as NormalizedEvent),
      bg({ id: 't' }),
      task('t', 'started', { toolUseId: 'ag' }),
      task('t', 'completed'),
      cleared(),
    ]
    expect([...clearedIds(events)].sort()).toEqual(['ag', 't'])
  })

  it('includes Agent tool-use ids by tool.result when they have no task frames', () => {
    const events = [
      env({ type: 'tool.call', id: 'ag1', name: 'Agent', input: {} } as NormalizedEvent),
      env({ type: 'tool.result', id: 'ag1', ok: true } as NormalizedEvent),
      env({ type: 'tool.call', id: 'ag2', name: 'Task', input: {} } as NormalizedEvent),
      task('t2', 'started', { toolUseId: 'ag2' }),
      env({ type: 'tool.result', id: 'ag2', ok: true } as NormalizedEvent),
      env({ type: 'tool.call', id: 'bash1', name: 'Bash', input: {} } as NormalizedEvent),
      env({ type: 'tool.result', id: 'bash1', ok: true } as NormalizedEvent),
      cleared(),
    ]
    expect([...clearedIds(events)]).toEqual(['ag1'])
  })

  it('a task orphaned by a crash (no session.exited) is cleared when the marker records nothing live', () => {
    const events = [bg({ id: 'a' }), clearedLive([])]
    expect(clearedIds(events).has('a')).toBe(true)
    expect(listBackgroundTasks(events, []).finished).toEqual([])
  })

  it('a task the marker records as live is not cleared', () => {
    const got = clearedIds([bg({ id: 'a' }, { id: 'b' }), clearedLive(['b'])])
    expect(got.has('a')).toBe(true)
    expect(got.has('b')).toBe(false)
  })

  it('a task seen only in a task frame before the marker is not cleared by the live rule', () => {
    const events = [task('s', 'started'), clearedLive([])]
    expect(clearedIds(events).has('s')).toBe(false)
    expect(ids(listBackgroundTasks([...events, bg({ id: 's' })], []).finished)).toEqual(['s'])
  })

  it('the live rule adds no Agent tool-use ids', () => {
    const before = [
      env({ type: 'tool.call', id: 'ag', name: 'Agent', input: {} } as NormalizedEvent),
      bg({ id: 't' }),
      task('t', 'started', { toolUseId: 'ag' }),
    ]
    const withLive = clearedIds([...before, clearedLive([])])
    const without = clearedIds([...before, cleared()])
    expect(withLive.has('t')).toBe(true)
    expect(withLive.has('ag')).toBe(without.has('ag'))
    expect([...withLive].filter((id) => id !== 't').sort()).toEqual([...without].sort())
  })
})
