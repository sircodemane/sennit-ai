// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Draft } from '../../shared/types.ts'
import { DraftCadence, useDraftCadence } from './draftCadence.ts'
import type { CadenceClock } from './draftCadence.ts'

afterEach(cleanup)

/** A clock that moves only when told, with timers fired by hand. */
function fakeClock() {
  let t = 1000
  let next = 0
  const timers = new Map<number, { fn: () => void; at: number; ms: number }>()
  const clock: CadenceClock = {
    now: () => t,
    set: (fn, ms) => {
      const id = ++next
      timers.set(id, { fn, at: t + ms, ms })
      return id
    },
    clear: (id) => void timers.delete(id as number),
  }
  return {
    clock,
    timers,
    /** The delays of the timers waiting. */
    waits: () => [...timers.values()].map((x) => x.ms),
    advance(ms: number) {
      t += ms
      for (const [id, x] of [...timers]) {
        if (x.at <= t) {
          timers.delete(id)
          x.fn()
        }
      }
    },
  }
}

const d = (text: string, messageId = 'm1'): Draft => ({ messageId, index: 0, text })

describe('DraftCadence', () => {
  it('shows a new draft at once', () => {
    const c = new DraftCadence(fakeClock().clock, () => {})
    const a = d('a')
    expect(c.offer(a)).toBe(a)
  })

  it('after a fast render, holds updates for 50 ms and then shows the latest one', () => {
    const f = fakeClock()
    const onChange = vi.fn()
    const c = new DraftCadence(f.clock, onChange)
    const a = d('a')
    c.offer(a)
    c.rendered(5)
    f.advance(10)
    expect(c.offer(d('ab'))).toBe(a)
    expect(f.waits()).toEqual([40])
    f.advance(20)
    const abc = d('abc')
    expect(c.offer(abc)).toBe(a)
    expect(f.waits()).toEqual([40]) // one wait, not one per update
    f.advance(19)
    expect(onChange).not.toHaveBeenCalled()
    f.advance(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(c.offer(abc)).toBe(abc)
  })

  it('after a 40 ms render, stretches the wait to 120 ms', () => {
    const f = fakeClock()
    const onChange = vi.fn()
    const c = new DraftCadence(f.clock, onChange)
    const a = d('a')
    c.offer(a)
    c.rendered(40)
    expect(c.waitMs).toBe(120)
    f.advance(60)
    const ab = d('ab')
    expect(c.offer(ab)).toBe(a) // past 50 ms, still held
    expect(f.waits()).toEqual([60])
    f.advance(59)
    expect(onChange).not.toHaveBeenCalled()
    f.advance(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(c.offer(ab)).toBe(ab)
  })

  it('shows an update at once when the wait has already passed', () => {
    const f = fakeClock()
    const c = new DraftCadence(f.clock, () => {})
    c.offer(d('a'))
    c.rendered(5)
    f.advance(50)
    const ab = d('ab')
    expect(c.offer(ab)).toBe(ab)
    expect(f.waits()).toEqual([])
  })

  it('a draft of another message starts over: shown at once, the wait cancelled and back to 50 ms', () => {
    const f = fakeClock()
    const onChange = vi.fn()
    const c = new DraftCadence(f.clock, onChange)
    c.offer(d('a'))
    c.rendered(40)
    f.advance(10)
    c.offer(d('ab'))
    const other = d('x', 'm2')
    expect(c.offer(other)).toBe(other)
    expect(f.waits()).toEqual([])
    expect(c.waitMs).toBe(50)
    f.advance(500)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('the draft going away starts over: nothing shown at once, the held text dropped', () => {
    const f = fakeClock()
    const onChange = vi.fn()
    const c = new DraftCadence(f.clock, onChange)
    c.offer(d('a'))
    c.rendered(40)
    f.advance(10)
    c.offer(d('ab'))
    expect(c.offer(undefined)).toBeUndefined()
    expect(f.waits()).toEqual([])
    f.advance(500)
    expect(onChange).not.toHaveBeenCalled()
    const again = d('a')
    expect(c.offer(again)).toBe(again)
    expect(c.waitMs).toBe(50)
  })
})

describe('useDraftCadence', () => {
  /** Renders the draft text through a child whose render takes `costMs` on the fake clock. */
  function setup(costMs: number) {
    const f = fakeClock()
    const renders: string[] = []
    function Slow({ text }: { text: string }) {
      f.advance(costMs)
      renders.push(text)
      return <p>{text}</p>
    }
    function Row({ draft }: { draft: Draft | undefined }) {
      const shown = useDraftCadence(draft, f.clock)
      return shown ? <Slow text={shown.text} /> : null
    }
    const view = render(<Row draft={d('a')} />)
    return { f, renders, view, Row }
  }

  it('measures a slow render and holds the next text for three times as long', () => {
    const { f, view, Row } = setup(40)
    view.rerender(<Row draft={d('ab')} />)
    expect(view.container.textContent).toBe('a')
    expect(f.waits()).toEqual([80]) // 120 ms from when 'a' was shown, 40 of them spent rendering it
    view.rerender(<Row draft={d('abc')} />)
    act(() => f.advance(80))
    expect(view.container.textContent).toBe('abc')
  })

  it('keeps 50 ms after a fast render', () => {
    const { f, view, Row } = setup(0)
    view.rerender(<Row draft={d('ab')} />)
    expect(f.waits()).toEqual([50])
  })

  it('drops the draft at once when it goes away', () => {
    const { f, view, Row } = setup(0)
    view.rerender(<Row draft={d('ab')} />)
    view.rerender(<Row draft={undefined} />)
    expect(view.container.textContent).toBe('')
    expect(f.waits()).toEqual([])
  })
})
