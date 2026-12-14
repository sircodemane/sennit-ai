import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SseReader, startTestServer } from '../../test/http-harness.ts'
import { waitFor } from '../../test/wait.ts'
import type { TestServer } from '../../test/http-harness.ts'
import { tmpHome } from '../../test/helpers.ts'

const servers: TestServer[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()))
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function start(opts: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const s = await startTestServer(opts)
  servers.push(s)
  return s
}

const INDEX = '<!doctype html><title>Sennit</title>'
const SECRET = '{"name":"not-for-you"}'

/** A built UI folder, with a file next to it that must never be served. */
async function webDir(): Promise<string> {
  const tmp = await tmpHome()
  cleanups.push(tmp.cleanup)
  const dir = path.join(tmp.dir, 'web')
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true })
  await fs.writeFile(path.join(dir, 'index.html'), INDEX)
  await fs.writeFile(path.join(dir, 'assets', 'app.js'), 'console.log(1)')
  await fs.writeFile(path.join(dir, 'assets', 'app.css'), 'body{}')
  await fs.writeFile(path.join(tmp.dir, 'package.json'), SECRET)
  return dir
}

/** A raw request, so the target goes on the wire exactly as written (fetch would normalize it). */
function rawGet(port: number, target: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method: 'GET' }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('startHttpServer', { timeout: 60_000 }, () => {
  it('serves the built UI: GET / is HTML, assets get their types, unknown paths get index.html', async () => {
    const s = await start({ staticDir: await webDir() })
    const root = await fetch(`${s.base}/`)
    expect(root.status).toBe(200)
    expect(root.headers.get('content-type')).toMatch(/^text\/html/)
    expect(root.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await root.text()).toBe(INDEX)
    // M4: the page may not be framed (clickjacking)
    for (const page of [root, await fetch(`${s.base}/sessions/abc`), await fetch(`${s.base}/index.html`)]) {
      expect(page.headers.get('x-frame-options')).toBe('DENY')
      expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'none'; frame-src 'none'")
    }

    const js = await fetch(`${s.base}/assets/app.js`)
    expect(js.headers.get('content-type')).toMatch(/^text\/javascript/)
    expect(js.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await js.text()).toBe('console.log(1)')
    expect((await fetch(`${s.base}/assets/app.css`)).headers.get('content-type')).toMatch(/^text\/css/)

    const deep = await fetch(`${s.base}/sessions/abc`)
    expect(deep.status).toBe(200)
    expect(await deep.text()).toBe(INDEX)

    const head = await fetch(`${s.base}/assets/app.js`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await fetch(`${s.base}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(405)
  })

  it('never serves a file outside the static folder', async () => {
    const s = await start({ staticDir: await webDir() })
    // Encoded traversal is refused by checkRequest (R14).
    const encoded = await fetch(`${s.base}/..%2fpackage.json`)
    expect(encoded.status).toBe(400)
    expect(await encoded.text()).not.toContain('not-for-you')
    for (const target of ['/../package.json', '/..%2Fpackage.json', '/%2e%2e/package.json', '/assets/../../package.json', '/..\\package.json']) {
      const res = await rawGet(s.server.port, target)
      expect(res.status, target).toBe(400)
      expect(res.body, target).not.toContain('not-for-you')
    }
    // A canonical path naming the outside file stays inside: index.html, never the file.
    const canonical = await fetch(`${s.base}/package.json`)
    expect(await canonical.text()).toBe(INDEX)
  })

  it('without a static folder, non-API paths are 404', async () => {
    const s = await start({ staticDir: null })
    const res = await fetch(`${s.base}/`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: expect.any(String) })
  })

  it('refuses a foreign Host header', async () => {
    const s = await start()
    const res = await new Promise<number>((resolve, reject) => {
      http.request({ host: '127.0.0.1', port: s.server.port, path: '/', headers: { host: 'evil.example' } }, (r) => {
        r.resume()
        resolve(r.statusCode ?? 0)
      }).on('error', reject).end()
    })
    expect(res).toBe(403)
  })

  it('falls back to a free port when the requested one is taken', async () => {
    const blocker = net.createServer()
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r))
    cleanups.push(() => new Promise((r) => blocker.close(() => r())))
    const taken = (blocker.address() as net.AddressInfo).port
    const s = await start({ port: taken })
    expect(s.server.port).not.toBe(taken)
    expect(s.server.port).toBeGreaterThan(0)
    expect((await s.api('POST', '/api/health/refresh')).status).toBe(200)
  })

  it('close() ends open event streams and resolves', async () => {
    const s = await start()
    const { status, reader } = await SseReader.open(s.base, { token: 'test-token' })
    expect(status).toBe(200)
    await reader.next((e) => e.type === 'snapshot', 'snapshot')
    expect(s.hub.size).toBe(1)
    await s.server.close()
    await waitFor(() => reader.ended, 'stream ended')
    expect(s.hub.size).toBe(0)
    await s.server.close() // idempotent
    reader.close()
  })

  it('a client that drops mid-body does not take the server down', async () => {
    const s = await start()
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(s.server.port, '127.0.0.1', () => {
        socket.write(
          `POST /api/projects HTTP/1.1\r\nHost: 127.0.0.1:${s.server.port}\r\nx-sennit-token: test-token\r\n` +
          'content-type: application/json\r\ncontent-length: 100\r\n\r\n{"path":',
        )
        setImmediate(() => { socket.destroy(); resolve() })
      })
      socket.on('error', reject)
    })
    expect((await s.api('POST', '/api/health/refresh')).status).toBe(200)
  })
})
