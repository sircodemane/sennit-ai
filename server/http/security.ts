import { createHash, timingSafeEqual } from 'node:crypto'

type Headers = Record<string, string | string[] | undefined>
type Req = { method: string; url: string; headers: Headers }
type Ctx = { port: number; token: string; devOrigin?: string }
export type CheckResult = { ok: true } | { ok: false; status: 401 | 403 | 415; message: string }

const deny = (status: 401 | 403 | 415, message: string): CheckResult => ({ ok: false, status, message })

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

export function checkRequest(req: Req, ctx: Ctx): CheckResult {
  const host = header(req.headers, 'host')?.toLowerCase()
  if (host !== `127.0.0.1:${ctx.port}` && host !== `localhost:${ctx.port}`) return deny(403, 'Host not allowed.')

  const url = new URL(req.url, 'http://sennit.invalid')
  const path = url.pathname
  if (!path.startsWith('/api/')) return { ok: true }

  const origin = header(req.headers, 'origin')
  if (origin !== undefined) {
    const allowed = [`http://127.0.0.1:${ctx.port}`, `http://localhost:${ctx.port}`]
    if (ctx.devOrigin) allowed.push(ctx.devOrigin)
    if (!allowed.includes(origin)) return deny(403, 'Origin not allowed.')
  }

  const method = req.method.toUpperCase()
  let token = header(req.headers, 'x-sennit-token')
  if (token === undefined && method === 'GET' && path === '/api/events') token = url.searchParams.get('t') ?? undefined
  if (token === undefined || !tokenMatches(token, ctx.token)) return deny(401, 'Missing or wrong token.')

  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    const type = header(req.headers, 'content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type !== 'application/json') return deny(415, 'Content type must be application/json.')
  }
  return { ok: true }
}
