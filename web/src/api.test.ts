// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, connectEvents, get, PAGE_ID, initToken, post, setToken } from './api.ts'
import type { ServerEvent } from '../../shared/types.ts'

describe('initToken', () => {
  beforeEach(() => sessionStorage.clear())

  it('takes t from the URL, stores it and strips it from the address', () => {
    history.replaceState(null, '', '/?t=abc123&x=1')
    expect(initToken(window.location, sessionStorage)).toBe('abc123')
    expect(sessionStorage.getItem('sennit.token')).toBe('abc123')
    expect(window.location.search).toBe('?x=1')
  })

  it('falls back to sessionStorage on reload', () => {
    sessionStorage.setItem('sennit.token', 'kept')
    history.replaceState(null, '', '/')
    expect(initToken(window.location, sessionStorage)).toBe('kept')
  })

  it('returns null with neither', () => {
    history.replaceState(null, '', '/')
    expect(initToken(window.location, sessionStorage)).toBeNull()
  })
})

const jsonResponse = (status: number, body: unknown, statusText = '') =>
  new Response(JSON.stringify(body), { status, statusText, headers: { 'content-type': 'application/json' } })

describe('get and post', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends the token and JSON, even for an empty body', async () => {
    setToken('tok')
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(post('/api/health/refresh')).resolves.toEqual({ ok: true })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{}')
    expect(init.headers).toMatchObject({ 'x-sennit-token': 'tok', 'content-type': 'application/json' })
  })

  it('sends the page id on every request', async () => {
    expect(PAGE_ID).toMatch(/^[A-Za-z0-9-]{8,64}$/)
    setToken('tok')
    const fetchMock = vi.fn(async () => jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
    await get('/api/x')
    await post('/api/y')
    for (const [, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(init.headers).toMatchObject({ 'x-sennit-page': PAGE_ID })
    }
  })

  it('throws ApiError with the server message', async () => {
    setToken('tok')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(409, { error: 'Already answered.' })))
    const err = await post('/api/x', {}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 409, message: 'Already answered.' })
  })

  it('keeps the parsed error body on the ApiError', async () => {
    setToken('tok')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(409, { working: 3 })))
    await expect(post('/api/quit', {})).rejects.toMatchObject({ status: 409, body: { working: 3 } })
  })

  it('falls back to the status text', async () => {
    setToken('tok')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502, statusText: 'Bad Gateway' })))
    await expect(get('/api/x')).rejects.toMatchObject({ status: 502, message: 'Bad Gateway' })
  })

  it("says plainly when the request never reached Sennit, not the browser's text", async () => {
    setToken('tok')
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('NetworkError when attempting to fetch resource.'))))
    const err = await post('/api/x', {}).catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ message: "Couldn't reach Sennit. Check that it's still running." })
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(get('/api/x')).rejects.toMatchObject({ message: "Couldn't reach Sennit. Check that it's still running." })
  })

  it('lets an abort through as it is', async () => {
    setToken('tok')
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))))
    await expect(get('/api/x')).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('connectEvents', () => {
  const enc = new TextEncoder()
  const healthEvent: ServerEvent = { type: 'health', health: { claude: { status: 'ok', message: '' }, account: null, store: { path: 'p', writable: true } } }

  /** A response whose body the test feeds chunk by chunk. */
  function stream() {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) })
    return {
      response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      push: (s: string) => controller.enqueue(enc.encode(s)),
      end: () => controller.close(),
    }
  }

  beforeEach(() => {
    setToken('tok')
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends the page id header', async () => {
    const s = stream()
    const fetchMock = vi.fn(async () => s.response)
    vi.stubGlobal('fetch', fetchMock)
    const stop = connectEvents(() => {}, () => {})
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(PAGE_ID).toMatch(/^[A-Za-z0-9-]{8,64}$/)
    expect((init.headers as Record<string, string>)['x-sennit-page']).toBe(PAGE_ID)
    stop()
  })

  it('uses fetch with the token header, parses chunks split anywhere, skips comments and retry', async () => {
    const s = stream()
    const fetchMock = vi.fn(async () => s.response)
    vi.stubGlobal('fetch', fetchMock)
    const events: ServerEvent[] = []
    const statuses: string[] = []
    const stop = connectEvents((e) => events.push(e), (st) => statuses.push(st))
    await vi.advanceTimersByTimeAsync(0)
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('/api/events')
    expect(((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).headers).toMatchObject({ 'x-sennit-token': 'tok' })
    expect(statuses).toEqual(['open'])

    const text = `retry: 2000\n\n: hi\n\ndata: ${JSON.stringify(healthEvent)}\n\n`
    for (const ch of text) s.push(ch) // one character per chunk
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual([healthEvent])
    stop()
  })

  it('handles CRLF line endings', async () => {
    const s = stream()
    vi.stubGlobal('fetch', vi.fn(async () => s.response))
    const events: ServerEvent[] = []
    const stop = connectEvents((e) => events.push(e), () => {})
    await vi.advanceTimersByTimeAsync(0)
    s.push(`data: ${JSON.stringify(healthEvent)}\r\n\r\n`)
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual([healthEvent])
    stop()
  })

  it('reports lost on stream end and reconnects after the retry delay', async () => {
    const first = stream()
    const second = stream()
    const fetchMock = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response)
    vi.stubGlobal('fetch', fetchMock)
    const statuses: string[] = []
    const stop = connectEvents(() => {}, (st) => statuses.push(st))
    await vi.advanceTimersByTimeAsync(0)
    first.push('retry: 3000\n\n')
    first.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(statuses).toEqual(['open', 'lost'])
    await vi.advanceTimersByTimeAsync(2900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(statuses).toEqual(['open', 'lost', 'open'])
    stop()
  })

  it('backs off after network errors, capped at 10 s', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('network')
    })
    vi.stubGlobal('fetch', fetchMock)
    const statuses: string[] = []
    const stop = connectEvents(() => {}, (st) => statuses.push(st))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3 + 7)
    expect(new Set(statuses)).toEqual(new Set(['lost']))
    stop()
  })

  it('retry: 0 with an immediate end still waits at least 1 s between attempts', async () => {
    const fetchMock = vi.fn(async () => {
      const s = stream()
      s.push('retry: 0\n\n')
      s.end()
      return s.response
    })
    vi.stubGlobal('fetch', fetchMock)
    const stop = connectEvents(() => {}, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    stop()
  })

  it('repeated accept-then-close grows the backoff', async () => {
    const fetchMock = vi.fn(async () => {
      const s = stream()
      s.end()
      return s.response
    })
    vi.stubGlobal('fetch', fetchMock)
    const stop = connectEvents(() => {}, () => {})
    await vi.advanceTimersByTimeAsync(0) // attempt 1
    await vi.advanceTimersByTimeAsync(1000) // attempt 2 after 1 s
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1500) // 2 s needed for attempt 3
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(600)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    stop()
  })

  it('a stream that delivers an event resets the backoff', async () => {
    let n = 0
    const fetchMock = vi.fn(async () => {
      const s = stream()
      if (++n === 3) s.push(`data: ${JSON.stringify(healthEvent)}\n\n`)
      s.end()
      return s.response
    })
    vi.stubGlobal('fetch', fetchMock)
    const stop = connectEvents(() => {}, () => {})
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000) // attempt 2
    await vi.advanceTimersByTimeAsync(2000) // attempt 3 delivers an event
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1000) // reset: next delay is 1 s again
    expect(fetchMock).toHaveBeenCalledTimes(4)
    stop()
  })

  it('reports restarted on 401 and stops reconnecting', async () => {
    const first = stream()
    const fetchMock = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValue(new Response('no', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const statuses: string[] = []
    connectEvents(() => {}, (st) => statuses.push(st))
    await vi.advanceTimersByTimeAsync(0)
    first.end()
    await vi.advanceTimersByTimeAsync(5000)
    expect(statuses).toEqual(['open', 'lost', 'restarted'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('stop aborts the fetch and prevents reconnecting', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const s = stream()
      init.signal?.addEventListener('abort', () => s.end())
      return s.response
    })
    vi.stubGlobal('fetch', fetchMock)
    const statuses: string[] = []
    const stop = connectEvents(() => {}, (st) => statuses.push(st))
    await vi.advanceTimersByTimeAsync(0)
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(statuses).toEqual(['open'])
  })
})
