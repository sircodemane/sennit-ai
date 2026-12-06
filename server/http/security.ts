import { createHash, timingSafeEqual } from 'node:crypto'

type Headers = Record<string, string | string[] | undefined>
type Req = { method: string; url: string; headers: Headers }
type Ctx = { port: number; token: string; devOrigin?: string }
export type CheckResult =
  | { ok: true; path: string; query: URLSearchParams }
  | { ok: false; status: 400 | 401 | 403 | 415; message: string }

const deny = (status: 400 | 401 | 403 | 415, message: string): CheckResult => ({ ok: false, status, message })
const BASE = 'http://sennit.invalid'

function header(headers: Headers, name: string): string | undefined {
  const v = headers[name]
  return Array.isArray(v) ? v[0] : v
}

// Compare digests so unequal lengths do not throw and length is not leaked.
function tokenMatches(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

// The one parser of the request target. Only canonical targets are accepted,
// so routing on the returned path cannot differ from what is checked here.
function parseTarget(raw: string): { path: string; query: URLSearchParams } | null {
  try {
    if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null
    if (/%(2f|5c|2e)/i.test(raw)) return null
    const q = raw.indexOf('?')
    const rawPath = q === -1 ? raw : raw.slice(0, q)
    if (rawPath.split('/').some((seg) => seg === '.' || seg === '..')) return null
    const url = new URL(raw, BASE)
    if (url.origin !== BASE || url.pathname !== rawPath) return null
    return { path: url.pathname, query: url.searchParams }
  } catch {
    return null
  }
}

export function checkRequest(req: Req, ctx: Ctx): CheckResult {
  const target = parseTarget(req.url)
  if (!target) return deny(400, 'Bad request path.')
  const { path, query } = target

  let decoded: string
  try {
    decoded = decodeURIComponent(path).toLowerCase()
  } catch {
    return deny(400, 'Bad request path.')
  }
  const isApi = path === '/api' || path.startsWith('/api/')
  if (!isApi && decoded.startsWith('/api')) return deny(400, 'Bad request path.')

  const host = header(req.headers, 'host')?.toLowerCase()
  if (host !== `127.0.0.1:${ctx.port}` && host !== `localhost:${ctx.port}`) return deny(403, 'Host not allowed.')
  if (!isApi) return { ok: true, path, query }

  const origin = header(req.headers, 'origin')
  if (origin !== undefined) {
    const allowed = [`http://127.0.0.1:${ctx.port}`, `http://localhost:${ctx.port}`]
    if (ctx.devOrigin) allowed.push(ctx.devOrigin)
    if (!allowed.includes(origin)) return deny(403, 'Origin not allowed.')
  }

  const method = req.method.toUpperCase()
  let token = header(req.headers, 'x-sennit-token')
  if (token === undefined && method === 'GET' && path === '/api/events') token = query.get('t') ?? undefined
  if (token === undefined || !tokenMatches(token, ctx.token)) return deny(401, 'Missing or wrong token.')

  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    const type = header(req.headers, 'content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type !== 'application/json') return deny(415, 'Content type must be application/json.')
  }
  return { ok: true, path, query }
}
