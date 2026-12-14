// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEnvelope, NormalizedEvent, SessionSummary } from '../../../shared/types.ts'
import { post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { TurnFooter } from './TurnFooter.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)

const T = Date.parse('2026-12-07T10:00:00Z')
const at = (offsetMs: number) => new Date(T + offsetMs).toISOString()
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', projectId: 'p', title: 'T', cwd: '/a', model: 'opus', permissionMode: 'default',
  createdAt: 't', lastActiveAt: 't', state: 'working', openDecisions: 0, liveTasks: [], ...over,
})
const log = (...events: [number, NormalizedEvent][]): EventEnvelope[] => events.map(([ms, event], i) => ({ seq: i + 1, at: at(ms), event }))
const running: [number, NormalizedEvent] = [0, { type: 'state', state: 'running' }]

function show(over: Partial<SessionSummary>, events: EventEnvelope[]) {
  useSennit.setState({ sessions: { s1: summary(over) }, selectedSessionId: 's1', events: { s1: events } })
  return render(<TurnFooter sessionId="s1" />)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(T + 42_000)
  mockPost.mockReset()
  mockPost.mockResolvedValue({})
  useSennit.setState({ ...initialState })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('TurnFooter', () => {
  it('shows the running tool and the elapsed time, ticking each second', () => {
    show({}, log(running, [1000, { type: 'tool.call', id: 'c1', name: 'Bash', input: { command: 'npm test' } }]))
    expect(screen.getByText('Running Bash')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.getByText('0:42')).toBeTruthy()
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.getByText('0:43')).toBeTruthy()
  })

  it('shows Thinking… between tools and Waiting for you with a decision open', () => {
    show({}, log(running))
    expect(screen.getByText('Thinking…')).toBeTruthy()
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'needs_you', openDecisions: 1 }) } }))
    expect(screen.getByText('Waiting for you')).toBeTruthy()
    expect(screen.queryByText('Thinking…')).toBeNull()
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('says Writing… while a draft exists', () => {
    show({}, log(running))
    act(() => useSennit.setState({ drafts: { s1: { messageId: 'm1', index: 0, text: 'Hi' } } }))
    expect(screen.getByText('Writing…')).toBeTruthy()
    expect(screen.queryByText('Thinking…')).toBeNull()
  })

  it('shows nothing when idle, even with background tasks', () => {
    const { container } = show({ state: 'idle', liveTasks: [{ id: 'a', ambient: false }, { id: 'b', ambient: false }] }, log(running))
    expect(container.innerHTML).toBe('')
  })

  it('shows nothing while working if no turn has begun', () => {
    const { container } = show({}, [])
    expect(container.innerHTML).toBe('')
  })

  it('has a spinner that is hidden from assistive tech', () => {
    show({}, log(running))
    const spinner = document.querySelector('[aria-hidden="true"]')
    expect(spinner).not.toBeNull()
    expect(spinner?.textContent).toBe('')
    expect(screen.getByText('Thinking…').getAttribute('aria-hidden')).toBeNull()
  })

  it('lists queued messages under Up next, each with Cancel', async () => {
    show({}, log(
      running,
      [1, { type: 'user.message', mode: 'next', id: 'u1', text: 'first line\nsecond' }],
      [2, { type: 'user.message', mode: 'next', id: 'u2', text: 'another' }],
      [3, { type: 'user.message', mode: 'next', id: 'u3', text: 'sent' }],
      [4, { type: 'user.queue', id: 'u3', queue: 'done' }],
    ))
    expect(screen.getByText('Up next')).toBeTruthy()
    expect(screen.getByText(/first line/)).toBeTruthy()
    expect(screen.getByText('another')).toBeTruthy()
    expect(screen.queryByText('sent')).toBeNull()
    const cancels = screen.getAllByRole('button', { name: /Cancel/ })
    expect(cancels).toHaveLength(2)
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(cancels[0]!)
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/cancel-message', { messageId: 'u1' })
  })

  it('shows Up next even when no turn is running', () => {
    show({ state: 'idle' }, log([1, { type: 'user.message', mode: 'next', id: 'u1', text: 'queued one' }]))
    expect(screen.getByText('Up next')).toBeTruthy()
    expect(screen.queryByText('Thinking…')).toBeNull()
  })

  it('shows the error when a cancel fails', async () => {
    mockPost.mockRejectedValue(new Error('too late'))
    show({}, log([1, { type: 'user.message', mode: 'next', id: 'u1', text: 'queued one' }]))
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: /Cancel/ }))
    expect((await screen.findByRole('alert')).textContent).toContain('too late')
  })

  it('a cancel error can be dismissed, and goes once the queued message is gone', async () => {
    mockPost.mockRejectedValue(new Error('too late'))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const queued = log([1, { type: 'user.message', mode: 'next', id: 'u1', text: 'queued one' }], [2, { type: 'user.message', mode: 'next', id: 'u2', text: 'queued two' }])
    show({}, queued)
    await user.click(screen.getAllByRole('button', { name: /Cancel/ })[0]!)
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()

    await user.click(screen.getAllByRole('button', { name: /Cancel/ })[0]!)
    await screen.findByRole('alert')
    act(() => useSennit.setState({ events: { s1: [...queued, { seq: 3, at: at(3), event: { type: 'user.queue', id: 'u1', queue: 'done' } }] } }))
    expect(screen.getByText('queued two')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
