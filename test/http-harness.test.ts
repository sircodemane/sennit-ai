import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { ServerEvent } from '../shared/types.ts'
import type { FeatureView } from '../shared/workflow.ts'
import { SseReader } from './http-harness.ts'
import { waitFor } from './wait.ts'

/** An event stream the test writes to by hand. */
async function stream() {
  const server = http.createServer()
  let res!: http.ServerResponse
  const connected = new Promise<void>((resolve) => {
    server.once('request', (_req, r: http.ServerResponse) => {
      res = r
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      r.flushHeaders()
      resolve()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const opened = await SseReader.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { token: 't' })
  await connected
  const reader = opened.reader
  closers.push(async () => {
    reader.close()
    res.destroy()
    await new Promise((r) => server.close(r))
  })
  let sent = 0
  /** Writes `e` and waits for the reader to have it. */
  const send = async (e: ServerEvent) => {
    res.write(`data: ${JSON.stringify(e)}\n\n`)
    sent++
    await waitFor(() => reader.events.length === sent, `event ${sent} read`)
  }
  return { reader, send, end: () => res.end() }
}

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

const feature = (id: string, phase: string): ServerEvent => ({ type: 'feature.updated', feature: { id, phase } as unknown as FeatureView })

describe('SseReader', () => {
  it('feature() resolves on a state that arrived before the call', async () => {
    const s = await stream()
    await s.send(feature('a', 'running'))
    const f = await s.reader.feature('a', (x) => x.phase === 'running', 'a running')
    expect(f.id).toBe('a')
  })

  it("feature() is per feature: another feature's later events don't hide it", async () => {
    const s = await stream()
    await s.send(feature('a', 'running'))
    await s.send(feature('b', 'planning'))
    await s.send(feature('a', 'done'))
    expect((await s.reader.feature('b', (x) => x.phase === 'planning', 'b planning')).id).toBe('b')
    expect((await s.reader.feature('a', (x) => x.phase === 'done', 'a done')).phase).toBe('done')
  })

  it('the reader rejects every pending wait when the stream ends', async () => {
    const s = await stream()
    const waits = [
      s.reader.feature('a', (x) => x.phase === 'done', 'a done'),
      s.reader.next((e) => e.type === 'health', 'health'),
    ]
    s.end()
    await Promise.all([expect(waits[0]).rejects.toThrow(/a done/), expect(waits[1]).rejects.toThrow(/health/)])
  })

  it('a session that exits with a non-zero code fails every pending wait', async () => {
    const s = await stream()
    const failed = expect(s.reader.feature('a', (x) => x.phase === 'done', 'a done')).rejects.toThrow(/a done.*s1.*boom/)
    await s.send({
      type: 'session.event', sessionId: 's1',
      envelope: { seq: 1, at: '', event: { type: 'session.exited', code: 1, reason: 'exited with code 1: boom' } },
    } as ServerEvent)
    await failed
  })

  it('a stopped session does not fail the waits', async () => {
    const s = await stream()
    const wait = s.reader.feature('a', (x) => x.phase === 'done', 'a done')
    await s.send({
      type: 'session.event', sessionId: 's1',
      envelope: { seq: 1, at: '', event: { type: 'session.exited', code: 1, reason: 'stopped' } },
    } as ServerEvent)
    await s.send(feature('a', 'done'))
    expect((await wait).phase).toBe('done')
  })
})
