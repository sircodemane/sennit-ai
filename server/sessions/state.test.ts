import { describe, it, expect } from 'vitest'
import type { SessionState } from '../../shared/types.ts'
import { deriveState } from './state.ts'

type Input = Parameters<typeof deriveState>[0]
const base: Input = { hasProcess: true, starting: false, claudeState: 'idle', openDecisions: 0, unread: false }

describe('deriveState', () => {
  const cases: Array<[string, Partial<Input>, SessionState]> = [
    ['error beats everything', { error: 'boom', starting: true, hasProcess: false, openDecisions: 2, claudeState: 'running', unread: true }, 'error'],
    ['starting beats asleep and the rest', { starting: true, hasProcess: false, openDecisions: 1, claudeState: 'running' }, 'starting'],
    ['no process and read is asleep, whatever was open', { hasProcess: false, openDecisions: 1 }, 'asleep'],
    ['no process and unread is done_unread', { hasProcess: false, openDecisions: 1, unread: true }, 'done_unread'],
    ['open decisions need you, even while running', { openDecisions: 1, claudeState: 'running', unread: true }, 'needs_you'],
    ['running is working', { claudeState: 'running', unread: true }, 'working'],
    ['requires_action is working', { claudeState: 'requires_action' }, 'working'],
    ['idle and unread is done_unread', { unread: true }, 'done_unread'],
    ['idle and read is idle', {}, 'idle'],
    ['no state reported yet is idle', { claudeState: undefined }, 'idle'],
  ]
  for (const [name, patch, want] of cases) {
    it(name, () => expect(deriveState({ ...base, ...patch })).toBe(want))
  }
})
