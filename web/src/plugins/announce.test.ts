import { describe, expect, it, vi } from 'vitest'
import { ApiError, UNREACHABLE } from '../api.ts'
import type { post as apiPost } from '../api.ts'
import type { State } from '../store.ts'
import { startAnnouncing } from './announce.ts'

type Open = State['openPlugin']
const A: Open = { pluginId: 'a', projectId: 'p1', besideSessionId: null }

const B: Open = { pluginId: 'b', projectId: 'p1', besideSessionId: null }

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
/** Lets promise callbacks (catch, finally, the follow-up send) run. */
const settled = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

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
  it('posts when the open plugin changes, not for an unrelated state change or an equal value', async () => {
    const { postFn, change } = setup()
    change(null)
    expect(postFn).not.toHaveBeenCalled()
    change(A)
    expect(postFn).toHaveBeenCalledTimes(1)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
    change({ ...A })
    await settled()
    expect(postFn).toHaveBeenCalledTimes(1)
    change(null)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: null })
  })

  it('announces again on every connected(), with the same value', async () => {
    const { announcing, postFn, change } = setup()
    change(A)
    await settled()
    announcing.connected()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
  })

  it('ignores a 409 and an unreachable server silently', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { announcing, postFn } = setup(A)
    postFn.mockRejectedValueOnce(new ApiError(409, 'This page has no live connection.'))
    announcing.connected()
    await settled()
    postFn.mockRejectedValueOnce(new Error(UNREACHABLE))
    announcing.connected()
    await settled()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('logs any other failure', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { announcing, postFn } = setup(A)
    postFn.mockRejectedValueOnce(new ApiError(500, 'boom'))
    announcing.connected()
    await settled()
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('sends one post at a time and coalesces changes into one follow-up with the latest value', async () => {
    const { postFn, change } = setup()
    const first = deferred()
    postFn.mockReturnValueOnce(first.promise)
    change(A)
    change(null)
    change(B)
    expect(postFn).toHaveBeenCalledTimes(1)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
    first.resolve()
    await settled()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: B })
  })

  it('sends again after a failed post when the value moved on', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { postFn, change } = setup()
    const first = deferred()
    postFn.mockReturnValueOnce(first.promise)
    change(A)
    change(B)
    first.reject(new ApiError(500, 'boom'))
    await settled()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: B })
    spy.mockRestore()
  })

  it('sends again when connected() arrives while a post is pending, even with the same value', async () => {
    const { announcing, postFn, change } = setup()
    const first = deferred()
    postFn.mockReturnValueOnce(first.promise)
    change(A)
    announcing.connected()
    expect(postFn).toHaveBeenCalledTimes(1)
    first.resolve()
    await settled()
    expect(postFn).toHaveBeenCalledTimes(2)
    expect(postFn).toHaveBeenLastCalledWith('/api/page/plugin', { open: A })
  })

  it('sends nothing after stop(), even when a pending post settles', async () => {
    const { announcing, postFn, change } = setup()
    const first = deferred()
    postFn.mockReturnValueOnce(first.promise)
    change(A)
    change(B)
    announcing.stop()
    first.resolve()
    await settled()
    expect(postFn).toHaveBeenCalledTimes(1)
    announcing.connected()
    expect(postFn).toHaveBeenCalledTimes(1)
  })

  it('stops listening', () => {
    const { announcing, listeners } = setup()
    announcing.stop()
    expect(listeners.size).toBe(0)
  })
})
