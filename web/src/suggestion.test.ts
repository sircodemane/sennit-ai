import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import { currentSuggestion } from './suggestion.ts'

const log = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))
const suggest = (text: string): NormalizedEvent => ({ type: 'suggestion', text })

describe('currentSuggestion', () => {
  it('is null with no suggestion', () => {
    expect(currentSuggestion(log({ type: 'state', state: 'idle' }))).toBeNull()
    expect(currentSuggestion(undefined)).toBeNull()
  })

  it('is the latest suggestion', () => {
    expect(currentSuggestion(log(suggest('one')))).toBe('one')
    expect(currentSuggestion(log(suggest('one'), { type: 'state', state: 'idle' }, suggest('two')))).toBe('two')
  })

  it('goes stale once a message is sent after it', () => {
    expect(currentSuggestion(log(suggest('one'), { type: 'user.message', id: 'm', text: 'hi', mode: 'next' }))).toBeNull()
  })

  it('goes stale once a turn starts after it', () => {
    expect(currentSuggestion(log(suggest('one'), { type: 'state', state: 'running' }))).toBeNull()
  })
})
