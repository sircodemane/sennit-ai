import { describe, it, expect } from 'vitest'
import type { Decision, DecisionAnswer } from '../../shared/types.ts'
import { Inbox, InboxGone } from './inbox.ts'

const decision = (id: string, sessionId: string, createdAt: string): Decision =>
  ({ id, sessionId, createdAt, kind: 'permission', toolName: 'Bash', input: { command: 'ls' } })

describe('Inbox', () => {
  it('lists open decisions oldest first', () => {
    const inbox = new Inbox()
    inbox.open(decision('b', 's1', '2026-12-06T10:00:02.000Z'), () => {})
    inbox.open(decision('a', 's2', '2026-12-06T10:00:01.000Z'), () => {})
    inbox.open(decision('c', 's1', '2026-12-06T10:00:03.000Z'), () => {})
    expect(inbox.list().map((d) => d.id)).toEqual(['a', 'b', 'c'])
  })

  it('answers an open decision once, then throws InboxGone', () => {
    const inbox = new Inbox()
    const got: DecisionAnswer[] = []
    inbox.open(decision('a', 's1', '2026-12-06T10:00:01.000Z'), (a) => got.push(a))
    inbox.answer('a', { kind: 'allow' })
    expect(got).toEqual([{ kind: 'allow' }])
    expect(inbox.list()).toEqual([])
    expect(() => inbox.answer('a', { kind: 'deny' })).toThrow(InboxGone)
    expect(got).toHaveLength(1)
  })

  it('throws InboxGone for a closed or unknown decision', () => {
    const inbox = new Inbox()
    inbox.open(decision('a', 's1', '2026-12-06T10:00:01.000Z'), () => { throw new Error('must not be called') })
    inbox.close('a')
    expect(() => inbox.answer('a', { kind: 'allow' })).toThrow(InboxGone)
    expect(() => inbox.answer('nope', { kind: 'allow' })).toThrow(InboxGone)
    inbox.close('nope') // closing twice or closing an unknown id is harmless
  })

  it('counts open decisions per session', () => {
    const inbox = new Inbox()
    inbox.open(decision('a', 's1', '2026-12-06T10:00:01.000Z'), () => {})
    inbox.open(decision('b', 's1', '2026-12-06T10:00:02.000Z'), () => {})
    inbox.open(decision('c', 's2', '2026-12-06T10:00:03.000Z'), () => {})
    expect(inbox.countFor('s1')).toBe(2)
    expect(inbox.countFor('s2')).toBe(1)
    expect(inbox.countFor('s3')).toBe(0)
    inbox.close('a')
    expect(inbox.countFor('s1')).toBe(1)
  })
})
