import { describe, it, expect } from 'vitest'
import { checkRequest } from './security.ts'

type Req = Parameters<typeof checkRequest>[0]
type Ctx = Parameters<typeof checkRequest>[1]
const ctx: Ctx = { port: 7373, token: 'secret-token' }
const req = (o: Partial<Req> & { headers?: Req['headers'] } = {}): Req => ({
  method: 'GET',
  url: '/api/state',
  ...o,
  headers: { host: '127.0.0.1:7373', 'x-sennit-token': 'secret-token', ...o.headers },
})
const status = (r: ReturnType<typeof checkRequest>) => (r.ok ? 'ok' : r.status)

describe('checkRequest', () => {
  it('accepts a good request', () => {
    const r = checkRequest(req({ url: '/api/state?a=1' }), ctx)
    expect(r.ok && r.path).toBe('/api/state')
    expect(r.ok && r.query.get('a')).toBe('1')
  })
  it('returns path and query for static targets', () => {
    const r = checkRequest(req({ url: '/assets/x.js?v=2', headers: { 'x-sennit-token': undefined } }), ctx)
    expect(r.ok && r.path).toBe('/assets/x.js')
    expect(r.ok && r.query.get('v')).toBe('2')
  })
  it.each([
    '//api/sessions/x/send', '///api/sessions', '/api%2Fsessions', '/%61pi/sessions', '/API/sessions',
    '/Api/events?t=secret-token', '/api/../x', '/api/sessions/../..', '/api/%2e%2e/x', '/api/./x',
    '/api\\x', '//[x', '//a:b', 'http://[', 'http://127.0.0.1:7373/api/x', '/a%5Cb', '/x#/api', '/apix', '/%zz',
  ])('rejects target %s with 400 and never throws', (url) => {
    const base = { method: 'POST', url, headers: { origin: 'http://evil.com', 'content-type': 'text/plain', 'x-sennit-token': undefined } }
    expect(status(checkRequest(req(base), ctx))).toBe(400)
  })
  it('missing token with text/plain is 401, not 415', () => {
    const r = req({ method: 'POST', headers: { 'x-sennit-token': undefined, 'content-type': 'text/plain' } })
    expect(status(checkRequest(r, ctx))).toBe(401)
  })
  it('bad target is 400 before bad host is 403', () => {
    expect(status(checkRequest(req({ url: '//[x', headers: { host: 'evil.com:7373' } }), ctx))).toBe(400)
  })
  it('accepts localhost host, case-insensitively', () => {
    expect(status(checkRequest(req({ headers: { host: 'LocalHost:7373' } }), ctx))).toBe('ok')
  })
  it.each([['evil.com:7373'], ['127.0.0.1:7374'], ['127.0.0.1'], [undefined]])('rejects host %s with 403', (host) => {
    expect(status(checkRequest(req({ headers: { host, 'x-sennit-token': 'secret-token' } }), ctx))).toBe(403)
  })
  it('rejects bad host on static files too', () => {
    expect(status(checkRequest(req({ url: '/assets/x.js', headers: { host: 'evil.com:7373' } }), ctx))).toBe(403)
  })
  it('lets static files through without a token', () => {
    expect(status(checkRequest(req({ url: '/assets/x.js', headers: { 'x-sennit-token': undefined } }), ctx))).toBe('ok')
  })
  it('401 for missing and wrong token', () => {
    expect(status(checkRequest(req({ headers: { 'x-sennit-token': undefined } }), ctx))).toBe(401)
    expect(status(checkRequest(req({ headers: { 'x-sennit-token': 'nope' } }), ctx))).toBe(401)
    expect(status(checkRequest(req({ headers: { 'x-sennit-token': 'secret-token-longer' } }), ctx))).toBe(401)
  })
  it('401 for token in query on a POST', () => {
    const r = req({ method: 'POST', url: '/api/events?t=secret-token', headers: { 'x-sennit-token': undefined, 'content-type': 'application/json' } })
    expect(status(checkRequest(r, ctx))).toBe(401)
  })
  describe('query token on GET /api/events', () => {
    const q = (url: string, extra: Req['headers'] = {}) =>
      checkRequest(req({ url, headers: { 'x-sennit-token': undefined, ...extra } }), ctx)
    it('works with the right token', () => expect(status(q('/api/events?t=secret-token'))).toBe('ok'))
    it('wrong query token is 401', () => expect(status(q('/api/events?t=bad'))).toBe(401))
    it('not for other paths', () => {
      expect(status(q('/api/events/x?t=secret-token'))).toBe(401)
      expect(status(q('/api/eventsx?t=secret-token'))).toBe(401)
      expect(status(q('/api/state?t=secret-token'))).toBe(401)
    })
    it('header wins over query', () => {
      expect(status(q('/api/events?t=secret-token', { 'x-sennit-token': 'bad' }))).toBe(401)
    })
  })
  describe('origin', () => {
    const o = (origin: string, c = ctx) => status(checkRequest(req({ headers: { origin } }), c))
    it('allows own origins', () => {
      expect(o('http://127.0.0.1:7373')).toBe('ok')
      expect(o('http://localhost:7373')).toBe('ok')
    })
    it('rejects others, including null', () => {
      expect(o('http://evil.com')).toBe(403)
      expect(o('null')).toBe(403)
      expect(o('http://127.0.0.1:1')).toBe(403)
    })
    it('dev origin only when configured', () => {
      expect(o('http://localhost:5173')).toBe(403)
      expect(o('http://localhost:5173', { ...ctx, devOrigin: 'http://localhost:5173' })).toBe('ok')
    })
    it('is checked before the token', () => {
      expect(status(checkRequest(req({ headers: { origin: 'http://evil.com', 'x-sennit-token': undefined } }), ctx))).toBe(403)
    })
  })
  describe('content type', () => {
    const m = (method: string, ct?: string) =>
      status(checkRequest(req({ method, headers: ct === undefined ? {} : { 'content-type': ct } }), ctx))
    it('POST/PUT/PATCH need JSON', () => {
      for (const method of ['POST', 'PUT', 'PATCH']) {
        expect(m(method)).toBe(415)
        expect(m(method, 'text/plain')).toBe(415)
        expect(m(method, 'application/json')).toBe('ok')
        expect(m(method, 'Application/JSON; charset=utf-8')).toBe('ok')
      }
    })
    it('GET/HEAD/DELETE do not', () => {
      for (const method of ['GET', 'HEAD', 'DELETE']) expect(m(method)).toBe('ok')
    })
    it('not required on static paths', () => {
      expect(status(checkRequest(req({ method: 'POST', url: '/x', headers: {} }), ctx))).toBe('ok')
    })
  })
})
