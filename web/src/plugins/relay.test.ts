// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { post as apiPost } from '../api.ts'
import { startRelay } from './relay.ts'

let frameEl: HTMLIFrameElement
let otherEl: HTMLIFrameElement
let frameWin: Window
let otherWin: Window
let stop: () => void
const postFn = vi.fn()
const post = postFn as unknown as typeof apiPost

const send = (data: unknown, source: Window = frameWin) => window.dispatchEvent(new MessageEvent('message', { data, source }))
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  postFn.mockReset()
  postFn.mockResolvedValue({ ok: true, result: 'file text' })
  frameEl = document.createElement('iframe')
  otherEl = document.createElement('iframe')
  document.body.append(frameEl, otherEl)
  frameWin = frameEl.contentWindow!
  otherWin = otherEl.contentWindow!
  vi.spyOn(frameWin, 'postMessage').mockImplementation(() => {})
  vi.spyOn(otherWin, 'postMessage').mockImplementation(() => {})
  stop = startRelay({ frame: () => frameWin, nonce: 'n-1', pluginId: 'plug', projectId: 'p1', source: 'work', post })
})
afterEach(() => {
  stop()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('startRelay', () => {
  it('posts a valid call and replies with the result', async () => {
    send({ sennit: 'n-1', id: 7, call: { op: 'files.read', path: 'src/app.ts' } })
    await settle()
    expect(postFn).toHaveBeenCalledWith('/api/plugins/plug/call', { projectId: 'p1', source: 'work', call: { op: 'files.read', path: 'src/app.ts' } }, expect.any(AbortSignal))
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 7, result: 'file text' }, '*')
  })

  it('replies with the error when the server refuses the call', async () => {
    postFn.mockResolvedValue({ ok: false, error: 'blocked' })
    send({ sennit: 'n-1', id: 1, call: { op: 'data.set', key: 'k', value: { a: 1 } } })
    await settle()
    expect(postFn).toHaveBeenCalledWith('/api/plugins/plug/call', { projectId: 'p1', source: 'work', call: { op: 'data.set', key: 'k', value: { a: 1 } } }, expect.any(AbortSignal))
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 1, error: 'blocked' }, '*')
  })

  it('saves an undefined value as null', async () => {
    send({ sennit: 'n-1', id: 3, call: { op: 'data.set', key: 'k', value: undefined } })
    await settle()
    expect(postFn).toHaveBeenCalledWith('/api/plugins/plug/call', { projectId: 'p1', source: 'work', call: { op: 'data.set', key: 'k', value: null } }, expect.any(AbortSignal))
  })

  it('replies with the error when the request itself fails', async () => {
    postFn.mockRejectedValue(new Error("Couldn't reach Sennit."))
    send({ sennit: 'n-1', id: 2, call: { op: 'data.get', key: 'k' } })
    await settle()
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 2, error: "Couldn't reach Sennit." }, '*')
  })

  it('ignores a message from another window', async () => {
    send({ sennit: 'n-1', id: 1, call: { op: 'files.read', path: 'a' } }, otherWin)
    send({ sennit: 'n-1', id: 1, call: { op: 'files.read', path: 'a' } }, window)
    await settle()
    expect(postFn).not.toHaveBeenCalled()
    expect(frameWin.postMessage).not.toHaveBeenCalled()
    expect(otherWin.postMessage).not.toHaveBeenCalled()
  })

  it('ignores a message with the wrong nonce', async () => {
    send({ sennit: 'n-2', id: 1, call: { op: 'files.read', path: 'a' } })
    send({ id: 1, call: { op: 'files.read', path: 'a' } })
    send('hello')
    await settle()
    expect(postFn).not.toHaveBeenCalled()
    expect(frameWin.postMessage).not.toHaveBeenCalled()
  })

  it('never relays an unknown op or a malformed call', async () => {
    send({ sennit: 'n-1', id: 1, call: { op: 'commands.run', command: 'rm -rf /' } })
    send({ sennit: 'n-1', id: 2, call: { op: 'files.read', path: 5 } })
    send({ sennit: 'n-1', id: 3, call: { op: 'data.set', key: 'k' } })
    send({ sennit: 'n-1', id: 4 })
    await settle()
    expect(postFn).not.toHaveBeenCalled()
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 1, error: 'unknown call' }, '*')
  })

  it('ignores every message once stopped (a stale frame)', async () => {
    stop()
    send({ sennit: 'n-1', id: 1, call: { op: 'files.read', path: 'a' } })
    await settle()
    expect(postFn).not.toHaveBeenCalled()
    expect(frameWin.postMessage).not.toHaveBeenCalled()
  })

  it('drops a reply that arrives after the relay stopped', async () => {
    let finish: (v: unknown) => void = () => {}
    postFn.mockReturnValue(new Promise((r) => (finish = r)))
    send({ sennit: 'n-1', id: 1, call: { op: 'files.read', path: 'a' } })
    await settle()
    stop()
    finish({ ok: true, result: 'late' })
    await settle()
    expect(frameWin.postMessage).not.toHaveBeenCalled()
  })

  it('relays the write, remove and run calls', async () => {
    const calls = [
      { op: 'files.write', path: 'a.txt', content: 'hi' },
      { op: 'files.write', path: 'b.bin', content: { base64: 'AAE=' } },
      { op: 'files.remove', path: 'a.txt' },
      { op: 'run', command: 'build' },
    ]
    calls.forEach((call, i) => send({ sennit: 'n-1', id: i, call }))
    await settle()
    expect(postFn.mock.calls.map((c) => (c[1] as { call: unknown }).call)).toEqual(calls)
  })

  it('answers unknown call for a write with content that is not text', async () => {
    send({ sennit: 'n-1', id: 1, call: { op: 'files.write', path: 'a', content: 5 } })
    send({ sennit: 'n-1', id: 2, call: { op: 'files.write', path: 'a', content: { base64: 5 } } })
    send({ sennit: 'n-1', id: 3, call: { op: 'run', command: 5 } })
    await settle()
    expect(postFn).not.toHaveBeenCalled()
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 1, error: 'unknown call' }, '*')
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 2, error: 'unknown call' }, '*')
    expect(frameWin.postMessage).toHaveBeenCalledWith({ sennit: 'n-1', id: 3, error: 'unknown call' }, '*')
  })

  it('aborts its calls still waiting when it stops, so the server withdraws their asks', async () => {
    postFn.mockReturnValue(new Promise(() => {}))
    send({ sennit: 'n-1', id: 1, call: { op: 'files.read', path: 'a' } })
    await settle()
    const signal = postFn.mock.calls[0]![2] as AbortSignal | undefined
    expect(signal?.aborted).toBe(false)
    stop()
    expect(signal?.aborted).toBe(true)
  })
})
