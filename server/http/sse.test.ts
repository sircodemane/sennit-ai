import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { SseHub } from './sse.ts'
import type { Snapshot, ServerEvent } from '../../shared/types.ts'

class FakeRes extends EventEmitter {
  head: { status: number; headers: Record<string, string> } | null = null
  chunks: string[] = []
  ended = false
  writableLength = 0
  writeHead(status: number, headers: Record<string, string>) { this.head = { status, headers }; return this }
  write(s: string) { this.chunks.push(s); return true }
  end() { this.ended = true }
  destroyed = false
  destroy() { this.destroyed = true }
}
const fake = () => new FakeRes()
const asRes = (r: FakeRes) => r as unknown as http.ServerResponse
const snap = { projects: [], sessions: [], decisions: [] } as unknown as Snapshot
const ev = (n: string): ServerEvent => ({ type: 'snapshot', snapshot: { ...snap, note: n } as unknown as Snapshot })

afterEach(() => vi.useRealTimers())

describe('SseHub', () => {
  it('attach writes headers, retry and a snapshot', () => {
    const hub = new SseHub(() => snap)
    const r = fake()
    hub.attach(asRes(r))
    expect(r.head?.status).toBe(200)
    expect(r.head?.headers).toMatchObject({
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    expect(r.chunks[0]).toBe('retry: 2000\n\n')
    expect(r.chunks[1]).toBe(`data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`)
    expect(hub.size).toBe(1)
    hub.closeAll()
  })
  it('answers 500 and does not attach when the snapshot throws', () => {
    const hub = new SseHub(() => { throw new Error('boom') })
    const r = fake()
    hub.attach(asRes(r))
    expect(r.head?.status).toBe(500)
    expect(r.ended).toBe(true)
    expect(hub.size).toBe(0)
  })
  it('broadcast reaches every response', () => {
    const hub = new SseHub(() => snap)
    const a = fake(), b = fake()
    hub.attach(asRes(a)); hub.attach(asRes(b))
    hub.broadcast(ev('x'))
    for (const r of [a, b]) expect(r.chunks.at(-1)).toBe(`data: ${JSON.stringify(ev('x'))}\n\n`)
    hub.closeAll()
  })
  it('messages stay on one line even with newlines in data', () => {
    const hub = new SseHub(() => snap)
    const r = fake()
    hub.attach(asRes(r))
    hub.broadcast(ev('line1\nline2\r\nline3'))
    const msg = r.chunks.at(-1)!
    expect(msg.endsWith('\n\n')).toBe(true)
    expect(msg.slice(0, -2)).not.toMatch(/[\r\n]/)
    hub.closeAll()
  })
  it('removes a response on close or error', () => {
    const hub = new SseHub(() => snap)
    const a = fake(), b = fake()
    hub.attach(asRes(a)); hub.attach(asRes(b))
    a.emit('close'); b.emit('error', new Error('boom'))
    expect(hub.size).toBe(0)
    const n = a.chunks.length
    hub.broadcast(ev('y'))
    expect(a.chunks.length).toBe(n)
  })
  it('heartbeat writes a ping at the interval and stops when empty', () => {
    vi.useFakeTimers()
    const hub = new SseHub(() => snap, 1000)
    const r = fake()
    hub.attach(asRes(r))
    vi.advanceTimersByTime(1000)
    expect(r.chunks.at(-1)).toBe(': ping\n\n')
    r.emit('close')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('uses one timer for many responses', () => {
    vi.useFakeTimers()
    const hub = new SseHub(() => snap, 1000)
    hub.attach(asRes(fake())); hub.attach(asRes(fake()))
    expect(vi.getTimerCount()).toBe(1)
    hub.closeAll()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('closeAll ends every response and clears', () => {
    const hub = new SseHub(() => snap)
    const a = fake(), b = fake()
    hub.attach(asRes(a)); hub.attach(asRes(b))
    hub.closeAll()
    expect(a.ended && b.ended).toBe(true)
    expect(hub.size).toBe(0)
  })
  it('drops a response whose buffer exceeds 8 MiB', () => {
    const hub = new SseHub(() => snap)
    const slow = fake(), ok = fake()
    hub.attach(asRes(slow)); hub.attach(asRes(ok))
    slow.writableLength = 8 * 1024 * 1024 + 1
    hub.broadcast(ev('z'))
    expect(slow.destroyed).toBe(true)
    expect(ok.destroyed).toBe(false)
    expect(hub.size).toBe(1)
    hub.closeAll()
  })
  it('calls onPageGone only when the last stream of a page closes', () => {
    const gone = vi.fn()
    const hub = new SseHub(() => snap, 15_000, gone)
    const first = fake(), second = fake(), anon = fake()
    hub.attach(asRes(first), 'p1')
    hub.attach(asRes(second), 'p1')
    hub.attach(asRes(anon))
    first.emit('close')
    expect(gone).not.toHaveBeenCalled()
    expect(hub.hasPage('p1')).toBe(true)
    second.emit('close')
    expect(gone).toHaveBeenCalledTimes(1)
    expect(gone).toHaveBeenCalledWith('p1')
    expect(hub.hasPage('p1')).toBe(false)
    anon.emit('close')
    expect(gone).toHaveBeenCalledTimes(1)
    hub.closeAll()
  })
  it('keeps going when onPageGone throws: the close handler does not throw and closeAll ends every stream', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const hub = new SseHub(() => snap, 15_000, () => { throw new Error('boom') })
    const a = fake(), b = fake(), c = fake()
    hub.attach(asRes(a), 'p1')
    hub.attach(asRes(b), 'p2')
    hub.attach(asRes(c), 'p3')
    expect(() => a.emit('close')).not.toThrow()
    expect(hub.hasPage('p1')).toBe(false)
    hub.closeAll()
    expect(b.ended && c.ended).toBe(true)
    expect(hub.size).toBe(0)
    expect(error).toHaveBeenCalledTimes(3)
    error.mockRestore()
  })
})
