import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginWatchers, watchWork } from './watch.ts'
import type { ServerEvent } from '../../shared/types.ts'

afterEach(() => vi.useRealTimers())

function fakeWatch() {
  const state = { listener: () => {}, closed: 0 }
  const watch = (_dir: string, _opts: { recursive: boolean }, listener: () => void) => {
    state.listener = listener
    return { close: () => { state.closed++ } }
  }
  return { state, watch }
}

describe('watchWork', () => {
  it('fires once for three quick changes', () => {
    vi.useFakeTimers()
    const { state, watch } = fakeWatch()
    const onChange = vi.fn()
    watchWork('/w', onChange, 200, watch)
    state.listener()
    vi.advanceTimersByTime(100)
    state.listener()
    vi.advanceTimersByTime(100)
    state.listener()
    vi.advanceTimersByTime(199)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('stops: no call after the stop function, and the watcher is closed', () => {
    vi.useFakeTimers()
    const { state, watch } = fakeWatch()
    const onChange = vi.fn()
    const stop = watchWork('/w', onChange, 200, watch)
    state.listener()
    stop()
    vi.advanceTimersByTime(1000)
    expect(onChange).not.toHaveBeenCalled()
    expect(state.closed).toBe(1)
  })
})

describe('pluginWatchers', () => {
  it('broadcasts plugin.work with a rising revision for each change of a watched plugin', () => {
    vi.useFakeTimers()
    const { state, watch } = fakeWatch()
    const events: ServerEvent[] = []
    const w = pluginWatchers({ home: () => '/h', broadcast: (e) => events.push(e), watch, prepare: () => {} })
    w.watch('p1')
    state.listener()
    vi.advanceTimersByTime(200)
    state.listener()
    vi.advanceTimersByTime(200)
    expect(events).toEqual([
      { type: 'plugin.work', pluginId: 'p1', revision: 1 },
      { type: 'plugin.work', pluginId: 'p1', revision: 2 },
    ])
    w.unwatch('p1')
    expect(state.closed).toBe(1)
  })

  it('shares one watcher between pages: it stops only when the last page unwatches', () => {
    const { state, watch } = fakeWatch()
    let opened = 0
    const counting: typeof watch = (dir, opts, listener) => {
      opened++
      return watch(dir, opts, listener)
    }
    const w = pluginWatchers({ home: () => '/h', broadcast: () => {}, watch: counting, prepare: () => {} })
    w.watch('p1')
    w.watch('p1')
    expect(opened).toBe(1)
    w.unwatch('p1')
    expect(state.closed).toBe(0)
    w.unwatch('p1')
    expect(state.closed).toBe(1)
    w.unwatch('p1') // one too many: nothing to stop, and the next watch starts afresh
    w.watch('p1')
    expect(opened).toBe(2)
  })

  it('says why a folder cannot be watched', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const w = pluginWatchers({ home: () => '/h', broadcast: () => {}, watch: () => { throw new Error('nope') }, prepare: () => {} })
    w.watch('p1')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('p1'))
    warn.mockRestore()
  })
})
