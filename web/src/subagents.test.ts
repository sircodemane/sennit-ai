import { describe, expect, it } from 'vitest'
import { listSubagents, pickAgent, topAgentFor } from './subagents.ts'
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
