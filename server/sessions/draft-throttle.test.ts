import { describe, expect, it } from 'vitest'
import type { Draft } from '../../shared/types.ts'
import { DraftThrottle, type Timers } from './draft-throttle.ts'

function fakeTimers() {
  const pending = new Map<number, () => void>()
  let next = 1
  const timers: Timers = {
    set(fn) {
      const id = next++
      pending.set(id, fn)
      return id
    },
    clear(handle) {
      pending.delete(handle as number)
    },
  }
  return {
    timers,
    pending: () => pending.size,
    fire() {
      const fns = [...pending.values()]
      pending.clear()
      for (const fn of fns) fn()
    },
  }
}

const d = (text: string): Draft => ({ messageId: 'm1', index: 0, text })

function setup() {
  const sent: (Draft | null)[] = []
  const t = fakeTimers()
  const throttle = new DraftThrottle((x) => sent.push(x), 50, t.timers)
  return { sent, t, throttle }
}

describe('DraftThrottle', () => {
  it('sends the first draft at once', () => {
    const { sent, throttle } = setup()
    throttle.update(d('a'))
    expect(sent).toEqual([d('a')])
  })

  it('holds later drafts and sends only the latest when the window ends', () => {
    const { sent, t, throttle } = setup()
    throttle.update(d('a'))
    throttle.update(d('ab'))
    throttle.update(d('abc'))
    expect(sent).toEqual([d('a')])
    t.fire()
    expect(sent).toEqual([d('a'), d('abc')])
    // the send opened a new window: the next update is held again
    throttle.update(d('abcd'))
    expect(sent).toHaveLength(2)
    t.fire()
    expect(sent).toEqual([d('a'), d('abc'), d('abcd')])
    // a window that ends with nothing held sends nothing and closes
    t.fire()
    expect(sent).toHaveLength(3)
    throttle.update(d('abcde'))
    expect(sent).toHaveLength(4)
  })

  it('flush sends the held draft now and cancels the timer', () => {
    const { sent, t, throttle } = setup()
    throttle.update(d('a'))
    throttle.update(d('abc'))
    throttle.flush()
    expect(sent).toEqual([d('a'), d('abc')])
    expect(t.pending()).toBe(0)
    throttle.flush()
    expect(sent).toHaveLength(2)
  })

  it('clear sends null once, cancels the timer, and never sends the held draft afterwards', () => {
    const { sent, t, throttle } = setup()
    throttle.update(d('a'))
    throttle.update(d('abc'))
    throttle.clear()
    expect(sent).toEqual([d('a'), null])
    expect(t.pending()).toBe(0)
    t.fire()
    throttle.clear()
    expect(sent).toEqual([d('a'), null])
  })

  it('clear sends nothing when nothing was sent', () => {
    const { sent, throttle } = setup()
    throttle.clear()
    expect(sent).toEqual([])
  })

  it('current is the latest draft, null after clear', () => {
    const { throttle } = setup()
    expect(throttle.current).toBeNull()
    throttle.update(d('a'))
    throttle.update(d('abc'))
    expect(throttle.current).toEqual(d('abc'))
    throttle.clear()
    expect(throttle.current).toBeNull()
  })
})
