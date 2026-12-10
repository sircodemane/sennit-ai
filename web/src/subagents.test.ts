import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import { clearedIds } from './backgroundTasks.ts'
import { listSubagents, pickAgent, shownAgents, topAgentFor } from './subagents.ts'
import { agentInfo, buildTimeline } from './timeline.ts'
import type { ActionItem, TimelineItem } from './timeline.ts'

const agent = (id: string, over: Partial<ActionItem> = {}): ActionItem => ({
  kind: 'action', id, name: 'Agent', input: { description: id }, children: [], ...over,
})
const done = (id: string) => agent(id, { result: { ok: true, content: 'x' } })
const running = (id: string) => agent(id)
const stopped = (id: string) => agent(id, { stopped: true })

describe('listSubagents', () => {
  it('lists the top-level agents in timeline order, not nested ones', () => {
    const a2 = agent('a2')
    const a1 = agent('a1', { children: [a2] })
    const a3 = agent('a3')
    const items: TimelineItem[] = [
      { kind: 'text', id: 't', text: 'hi' },
      a1,
      { kind: 'action', id: 'r', name: 'Read', input: { file_path: 'x' }, children: [] },
      a3,
    ]
    expect(listSubagents(items)).toEqual([a1, a3])
  })
})

describe('pickAgent', () => {
  it('picks the last running agent when nothing is picked', () => {
    expect(pickAgent([done('a1'), running('a3')], undefined)).toBe('a3')
    expect(pickAgent([running('a1'), done('a3')], undefined)).toBe('a1')
  })

  it('falls back to the last agent when none is running', () => {
    expect(pickAgent([done('a1'), done('a3')], undefined)).toBe('a3')
  })

  it('keeps the pick while it is listed, even if another is running', () => {
    expect(pickAgent([done('a1'), running('a3')], 'a1')).toBe('a1')
  })

  it('falls back by the rule when the pick is gone', () => {
    expect(pickAgent([done('a1')], 'gone')).toBe('a1')
  })

  it('is undefined with no agents', () => {
    expect(pickAgent([], undefined)).toBeUndefined()
  })

  it('does not count a stopped agent as running', () => {
    expect(pickAgent([stopped('a1'), running('a3')], undefined)).toBe('a3')
    expect(pickAgent([running('a1'), stopped('a3')], undefined)).toBe('a1')
  })
})

describe('topAgentFor', () => {
  it('finds the top-level agent above a nested call', () => {
    const inner = agent('a2')
    const run: TimelineItem = { kind: 'run', id: 'run1', actions: [inner] } as unknown as TimelineItem
    const a1 = agent('a1', { children: [run] })
    const a3 = agent('a3')
    expect(topAgentFor([a1, a3], 'a2')).toBe('a1')
    expect(topAgentFor([a1, a3], 'a3')).toBe('a3')
    expect(topAgentFor([a1, a3], 'nope')).toBeUndefined()
  })
})

describe('an agent cut off by a crash, once the log is repaired', () => {
  // Sennit appends session.exited at load when it crashed (or was forced to quit) after session.ready.
  const events: EventEnvelope[] = ([
    { type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'review spec' } },
    { type: 'session.exited', code: null, reason: 'Sennit closed before Claude exited' },
    { type: 'tasks.cleared', live: [] },
  ] satisfies NormalizedEvent[]).map((event, i) => ({ seq: i + 1, at: '2026-12-10T00:00:00.000Z', event }))

  it('is stopped, and Clear hides it', () => {
    const agents = listSubagents(buildTimeline(events))
    expect(agents.map((a) => a.id)).toEqual(['a1'])
    expect(agentInfo(agents[0]).status).toBe('stopped')
    expect(shownAgents(agents, clearedIds(events))).toEqual([])
  })
})
