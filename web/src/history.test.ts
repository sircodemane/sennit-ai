import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import { sentMessages } from './history.ts'

const log = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))
const sent = (id: string, text: string, mode: 'next' | 'now' | 'later' = 'next'): NormalizedEvent => ({ type: 'user.message', id, text, mode })

describe('sentMessages', () => {
  it('lists the messages sent, oldest first, whatever the mode', () => {
    expect(sentMessages(log(sent('a', 'one'), { type: 'assistant.text', id: 'x', text: 'reply' }, sent('b', 'two', 'now'), sent('c', 'three', 'later'))))
      .toEqual(['one', 'two', 'three'])
  })

  it('keeps a message that was cancelled before it ran', () => {
    expect(sentMessages(log(sent('a', 'one'), { type: 'user.queue', id: 'a', queue: 'cancelled' }))).toEqual(['one'])
  })

  it('shows two identical messages in a row once', () => {
    expect(sentMessages(log(sent('a', 'go'), sent('b', 'go'), sent('c', 'stop'), sent('d', 'go')))).toEqual(['go', 'stop', 'go'])
  })

  it('counts a repeated id once, with its latest text', () => {
    expect(sentMessages(log(sent('a', 'draft'), sent('b', 'other'), sent('a', 'final')))).toEqual(['final', 'other'])
  })

  it('is empty for no log', () => {
    expect(sentMessages(undefined)).toEqual([])
  })
})
