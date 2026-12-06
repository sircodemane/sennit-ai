// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEnvelope } from '../../shared/types.ts'
import { get } from './api.ts'
import { loadEvents } from './sessionActions.ts'
import { initialState, useSennit } from './store.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)

const env = (seq: number): EventEnvelope => ({ seq, at: 't', event: { type: 'state', state: 'idle' } })
const deferred = () => {
  let resolve!: (v: EventEnvelope[]) => void
  let reject!: (e: Error) => void
  const promise = new Promise<EventEnvelope[]>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}
const seqs = () => useSennit.getState().events.a?.map((e) => e.seq)

beforeEach(() => {
  mockGet.mockReset()
  useSennit.setState({ ...initialState })
})

describe('loadEvents overlapping loads', () => {
  it('a stale load that resolves late does not touch the newer load', async () => {
    const a1 = deferred()
    const a2 = deferred()
    mockGet.mockReturnValueOnce(a1.promise).mockReturnValueOnce(a2.promise)
    const first = loadEvents('a')
    useSennit.setState({ events: {} }) // a reconnect snapshot
    const second = loadEvents('a')
    a2.resolve([env(5), env(6)])
    await second
    a1.resolve([env(1)])
    await first
    expect(seqs()).toEqual([5, 6])
  })

  it('a stale load that fails does not wipe the newer buffer or report', async () => {
    const a1 = deferred()
    const a2 = deferred()
    mockGet.mockReturnValueOnce(a1.promise).mockReturnValueOnce(a2.promise)
    const onError = vi.fn()
    const first = loadEvents('a', onError)
    useSennit.setState({ events: {} })
    const second = loadEvents('a', onError)
    a1.reject(new Error('late'))
    await first
    expect(useSennit.getState().events.a).toEqual([])
    a2.resolve([env(2)])
    await second
    expect(seqs()).toEqual([2])
    expect(onError).not.toHaveBeenCalled()
  })
})
