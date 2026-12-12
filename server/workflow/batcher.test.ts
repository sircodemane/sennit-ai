import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Batcher } from './batcher.ts'

describe('Batcher', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const make = () => {
    const fired: { key: string; at: number }[] = []
    const start = Date.now()
    const b = new Batcher({ quietMs: 30_000, maxWaitMs: 120_000, fire: (key) => fired.push({ key, at: Date.now() - start }) })
    return { b, fired }
  }

  it('fires after a quiet period, and no later than the max wait', () => {
    const { b, fired } = make()
    for (let t = 0; t <= 100_000; t += 20_000) {
      b.poke('f')
      vi.advanceTimersByTime(20_000)
    }
    // Pokes at 0, 20s … 100s: each is within 30s of the last, so only the max wait ends the batch.
    expect(fired).toEqual([{ key: 'f', at: 120_000 }])
    vi.advanceTimersByTime(300_000)
    expect(fired).toHaveLength(1)
  })

  it('fires once a key goes quiet, then starts a fresh batch on the next poke', () => {
    const { b, fired } = make()
    b.poke('f')
    vi.advanceTimersByTime(29_999)
    expect(fired).toEqual([])
    vi.advanceTimersByTime(1)
    expect(fired).toEqual([{ key: 'f', at: 30_000 }])
    b.poke('f')
    vi.advanceTimersByTime(30_000)
    expect(fired).toEqual([{ key: 'f', at: 30_000 }, { key: 'f', at: 60_000 }])
  })

  it('keeps keys apart, and cancel drops a batch', () => {
    const { b, fired } = make()
    b.poke('a')
    b.poke('b')
    b.cancel('a')
    vi.advanceTimersByTime(30_000)
    expect(fired.map((f) => f.key)).toEqual(['b'])
    b.poke('a')
    b.poke('b')
    b.cancelAll()
    vi.advanceTimersByTime(300_000)
    expect(fired.map((f) => f.key)).toEqual(['b'])
  })

  it('flush fires every waiting batch now, and pending counts them', () => {
    const { b, fired } = make()
    b.poke('a')
    b.poke('b')
    expect(b.pending()).toBe(2)
    b.flush()
    expect(fired).toEqual([{ key: 'a', at: 0 }, { key: 'b', at: 0 }])
    expect(b.pending()).toBe(0)
    vi.advanceTimersByTime(300_000)
    expect(fired).toHaveLength(2)
  })

  it('with a quiet period of 0 fires on the timer, never inside poke', () => {
    const fired: string[] = []
    const b = new Batcher({ quietMs: 0, maxWaitMs: 120_000, fire: (key) => fired.push(key) })
    b.poke('f')
    expect(fired).toEqual([])
    vi.advanceTimersByTime(0)
    expect(fired).toEqual(['f'])
  })
})
