import type { ServerEvent } from '../../shared/types.ts'

const TOKEN_KEY = 'sennit.token'
const TOKEN_HEADER = 'x-sennit-token'
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 10_000

const PAGE_HEADER = 'x-sennit-page'

/** This page load's id: the server counts its event streams and tracks its open plugin by it. */
export const PAGE_ID: string = crypto.randomUUID()

let token: string | null = null

export function setToken(value: string | null): void {
  token = value
}

/** Reads `?t=` (storing it for reloads and removing it from the address bar), else the stored token. */
export function initToken(location: Location, storage: Storage): string | null {
  const url = new URL(location.href)
  const fromUrl = url.searchParams.get('t')
  if (fromUrl !== null) {
    url.searchParams.delete('t')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    if (fromUrl) {
      storage.setItem(TOKEN_KEY, fromUrl)
      token = fromUrl
      return fromUrl
    }
  }
  token = storage.getItem(TOKEN_KEY)
  return token
}

export class ApiError extends Error {
  readonly status: number
  /** The parsed JSON error body, when there was one (quit's 409 carries `{ working }`). */
  readonly body?: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/** The message of a request that never reached Sennit. */
export const UNREACHABLE = "Couldn't reach Sennit. Check that it's still running."

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { [TOKEN_HEADER]: token ?? '', [PAGE_HEADER]: PAGE_ID }
  const init: RequestInit = signal === undefined ? { method, headers } : { method, headers, signal }
  if (method === 'POST') {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body ?? {})
  }
  let res: Response
  try {
    res = await fetch(path, init)
  } catch (err) {
    // An abort is the caller's own doing: let it through. Anything else never reached Sennit (fetch rejects with a
    // TypeError whose text is the browser's: "Failed to fetch", "NetworkError when attempting to fetch resource.").
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new Error(UNREACHABLE, { cause: err })
  }
  if (!res.ok) {
    let message = res.statusText
    let parsed: unknown
    try {
      parsed = await res.json()
      if (typeof parsed === 'object' && parsed !== null && 'error' in parsed && typeof parsed.error === 'string') message = parsed.error
    } catch {
      // not JSON: keep the status text
    }
    throw new ApiError(res.status, message, parsed)
  }
  const text = await res.text()
  return (text === '' ? undefined : JSON.parse(text)) as T
}

/** Message text of anything thrown. */
export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export const get = <T>(path: string): Promise<T> => request<T>('GET', path)
/** `signal` aborts the request: the server sees the page stop waiting. */
export const post = <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => request<T>('POST', path, body, signal)

export type ConnectionStatus = 'open' | 'lost' | 'restarted'

/**
 * Follows `/api/events` with fetch (so the token travels in a header, not the URL) and reconnects with backoff.
 * A 401 means Sennit restarted with a new token: report it and stop. Returns a function that stops everything.
 */
export function connectEvents(onEvent: (e: ServerEvent) => void, onStatus: (s: ConnectionStatus) => void): () => void {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let failures = 0
  let retryMs: number | null = null

  const dispatch = (data: string) => {
    let event: ServerEvent
    try {
      event = JSON.parse(data) as ServerEvent
    } catch {
      return // a malformed event must not kill the stream
    }
    // Only a stream that delivers something counts as healthy; accept-then-close keeps backing off.
    failures = 0
    onEvent(event)
  }

  const lost = () => {
    if (stopped) return
    onStatus('lost')
    const delay = Math.min(MAX_DELAY_MS, Math.max(BASE_DELAY_MS, retryMs ?? 0) * 2 ** failures)
    failures += 1
    timer = setTimeout(() => void run(), delay)
  }

  async function run(): Promise<void> {
    try {
      const res = await fetch('/api/events', { headers: { [TOKEN_HEADER]: token ?? '', [PAGE_HEADER]: PAGE_ID }, signal: abort.signal })
      if (stopped) return
      if (res.status === 401) {
        void res.body?.cancel()
        stopped = true
        onStatus('restarted')
        return
      }
      if (res.status !== 200 || !res.body) {
        void res.body?.cancel()
        return lost()
      }
      onStatus('open')
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let data: string[] = []
      const line = (l: string) => {
        if (l === '') {
          if (data.length > 0) dispatch(data.join('\n'))
          data = []
        } else if (l.startsWith(':')) {
          // comment
        } else {
          const i = l.indexOf(':')
          const field = i === -1 ? l : l.slice(0, i)
          const value = i === -1 ? '' : l.slice(i + 1).replace(/^ /, '')
          if (field === 'data') data.push(value)
          else if (field === 'retry' && /^\d+$/.test(value)) retryMs = Number(value)
        }
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        // A trailing \r may be half of \r\n: leave it for the next chunk.
        const parts = buffer.split(/\r\n|\n|\r(?!$)/)
        buffer = parts.pop() ?? ''
        for (const l of parts) line(l)
      }
      lost()
    } catch {
      lost()
    }
  }

  void run()
  return () => {
    stopped = true
    clearTimeout(timer)
    abort.abort()
  }
}
