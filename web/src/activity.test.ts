import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import { turnActivity } from './activity.ts'

const log = (...events: [string, NormalizedEvent][]): EventEnvelope[] => events.map(([at, event], i) => ({ seq: i + 1, at, event }))
const running: NormalizedEvent = { type: 'state', state: 'running' }
const call = (id: string, command: string, extra: object = {}): NormalizedEvent => ({ type: 'tool.call', id, name: 'Bash', input: { command }, ...extra })

describe('turnActivity', () => {
  it('is null when no turn is running', () => {
    expect(turnActivity([], 0)).toBeNull()
    expect(turnActivity(log(['t1', running], ['t2', { type: 'turn.done', ok: true }]), 0)).toBeNull()
  })

  it('reports the tool in flight, with the time the turn began', () => {
    const r = turnActivity(log(['t1', running], ['t2', call('c1', 'npm test')]), 0)
    expect(r).toEqual({ activity: { kind: 'tool', tool: 'Bash', summary: 'npm test' }, startedAt: 't1' })
  })

  it('is thinking between tools and at the start', () => {
    expect(turnActivity(log(['t1', running]), 0)?.activity).toEqual({ kind: 'thinking' })
    const r = turnActivity(log(['t1', running], ['t2', call('c1', 'ls')], ['t3', { type: 'tool.result', id: 'c1', ok: true, content: '' }]), 0)
    expect(r?.activity).toEqual({ kind: 'thinking' })
  })

  it('is writing while a draft exists and no tool runs', () => {
    expect(turnActivity(log(['t1', running]), 0, true)?.activity).toEqual({ kind: 'writing' })
  })

  it('a running tool outranks writing', () => {
    expect(turnActivity(log(['t1', running], ['t2', call('c1', 'ls')]), 0, true)?.activity).toMatchObject({ kind: 'tool' })
  })

  it('waiting outranks writing', () => {
    expect(turnActivity(log(['t1', running]), 1, true)?.activity).toEqual({ kind: 'waiting' })
  })

  it('a later running state in the same turn does not move the start', () => {
    const r = turnActivity(log(['t1', running], ['t2', { type: 'state', state: 'requires_action' }], ['t3', running]), 0)
    expect(r?.startedAt).toBe('t1')
  })

  it('a new turn starts after the last turn.done', () => {
    const r = turnActivity(log(['t1', running], ['t2', { type: 'turn.done', ok: true }], ['t3', running]), 0)
    expect(r?.startedAt).toBe('t3')
  })

  it('a turn cut short by Claude exiting does not bleed into the next turn', () => {
    const r = turnActivity(
      log(['t1', running], ['t2', call('c1', 'npm test')], ['t3', { type: 'session.exited', code: 1, reason: 'crashed' }], ['t4', running]),
      0,
    )
    expect(r).toEqual({ activity: { kind: 'thinking' }, startedAt: 't4' })
  })

  it('keeps the latest of several parallel calls until each has its result', () => {
    const events = [['t1', running], ['t2', call('c1', 'a')], ['t3', call('c2', 'b')]] as [string, NormalizedEvent][]
    expect(turnActivity(log(...events), 0)?.activity).toMatchObject({ summary: 'b' })
    const c2Done = [...events, ['t4', { type: 'tool.result', id: 'c2', ok: true, content: '' }]] as [string, NormalizedEvent][]
    expect(turnActivity(log(...c2Done), 0)?.activity).toMatchObject({ summary: 'a' })
  })

  it('ignores subagent calls', () => {
    const r = turnActivity(log(['t1', running], ['t2', call('c1', 'x', { parentToolUseId: 'agent' })]), 0)
    expect(r?.activity).toEqual({ kind: 'thinking' })
  })

  it('is waiting while a decision is open', () => {
    expect(turnActivity(log(['t1', running], ['t2', call('c1', 'ls')]), 1)?.activity).toEqual({ kind: 'waiting' })
  })
})
