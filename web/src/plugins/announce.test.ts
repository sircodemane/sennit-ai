import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api.ts'
import type { post as apiPost } from '../api.ts'
import type { State } from '../store.ts'
import { startAnnouncing } from './announce.ts'

type Open = State['openPlugin']
const A: Open = { pluginId: 'a', projectId: 'p1', besideSessionId: null }

function setup(initial: Open = null) {
  let open = initial
  const listeners = new Set<() => void>()
  const postFn = vi.fn().mockResolvedValue(undefined)
  const announcing = startAnnouncing({
    post: postFn as unknown as typeof apiPost,
    current: () => open,
    subscribe: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  })
  const change = (next: Open) => {
    open = next
    listeners.forEach((l) => l())
  }
  return { announcing, postFn, change, listeners }
}

describe('startAnnouncing', () => {
  it('posts when the open plugin changes, not for an unrelated state change or an equal value', () => {
    const { postFn, change } = setup()
    change(null)
    expect(postFn).not.toHaveBeenCalled()
    change(A)
    expect(postFn).toHaveBeenCalledTimes(1)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
    change({ ...A })
    expect(postFn).toHaveBeenCalledTimes(1)
    change(null)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: null })
  })

  it('announces again on every connected(), with the same value', () => {
    const { announcing, postFn, change } = setup()
    change(A)
    announcing.connected()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
  })

  it('ignores a 409', async () => {
    const { announcing, postFn } = setup(A)
    postFn.mockRejectedValue(new ApiError(409, 'This page has no live connection.'))
    announcing.connected()
    await Promise.resolve()
    expect(postFn).toHaveBeenCalledTimes(1)
  })

  it('stops listening', () => {
    const { announcing, listeners } = setup()
    announcing.stop()
    expect(listeners.size).toBe(0)
  })
})
