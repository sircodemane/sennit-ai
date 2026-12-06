// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEnvelope } from '../../shared/types.ts'
import { get } from './api.ts'
import { handleServerEvent, initialState, useSennit } from './store.ts'
import { useSessionEvents } from './useSessionEvents.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)

const env = (seq: number): EventEnvelope => ({ seq, at: 't', event: { type: 'state', state: 'idle' } })

beforeEach(() => {
  mockGet.mockReset()
  useSennit.setState({ ...initialState })
})
afterEach(cleanup)

describe('useSessionEvents', () => {
  it('fetches once under StrictMode and merges events that arrived meanwhile', async () => {
    let resolve!: (v: EventEnvelope[]) => void
    mockGet.mockReturnValue(new Promise((r) => (resolve = r)))
    renderHook(() => useSessionEvents('a'), { wrapper: StrictMode })
    expect(useSennit.getState().events.a).toEqual([])
    act(() => handleServerEvent({ type: 'session.event', sessionId: 'a', envelope: env(3) }))
    await act(async () => resolve([env(1), env(2), env(3)]))
    expect(useSennit.getState().events.a?.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('reloads after a snapshot clears events', async () => {
    mockGet.mockResolvedValue([env(1)])
    renderHook(() => useSessionEvents('a'))
    await waitFor(() => expect(useSennit.getState().events.a).toHaveLength(1))
    act(() => useSennit.setState({ events: {} }))
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })

  it('reports a failure, leaves events unloaded, and retries only on request', async () => {
    mockGet.mockRejectedValueOnce(new Error('nope')).mockResolvedValue([env(1)])
    const { result } = renderHook(() => useSessionEvents('a'))
    await waitFor(() => expect(result.current.error).toBe('nope'))
    expect(useSennit.getState().events.a).toBeUndefined()
    expect(mockGet).toHaveBeenCalledTimes(1)
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.events).toHaveLength(1))
    expect(result.current.error).toBeNull()
  })
})
