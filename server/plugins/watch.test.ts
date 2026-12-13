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
  it('broadcasts plugin.work with a rising revision for a watched plugin', async () => {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-watch-'))
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const events: ServerEvent[] = []
      const w = pluginWatchers({ home: () => home, broadcast: (e) => events.push(e) })
      w.watch('p1')
      await fs.writeFile(path.join(home, 'plugins', 'p1', 'work', 'index.html'), 'x')
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0))
      vi.advanceTimersByTime(200)
      expect(events).toEqual([{ type: 'plugin.work', pluginId: 'p1', revision: 1 }])
      w.stopAll()
    } finally {
      vi.useRealTimers()
      await fs.rm(home, { recursive: true, force: true })
    }
  })
})
