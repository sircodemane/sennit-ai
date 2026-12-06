// THROWAWAY SPIKE: does a real `claude` CLI session run well in a browser terminal on Windows?
// Run: node server.mjs   then open http://127.0.0.1:4870
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import pty from '@lydell/node-pty'
import { WebSocketServer } from 'ws'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT ?? 4870)
const CLAUDE = process.env.CLAUDE_BIN ?? (process.platform === 'win32' ? 'claude.exe' : 'claude')
const SCROLLBACK_BYTES = 2_000_000

/** @type {Map<string, {id:string, cwd:string, pty:any, buf:string, clients:Set<any>, lastOutput:number, exited:number|null, started:number}>} */
const sessions = new Map()

// Strip the vars Claude Code sets in its own children, so a server started from inside
// a Claude session doesn't spawn "nested" sessions.
function childEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]
  return env
}

function spawnSession(cwd, cols = 120, rows = 32) {
  const id = randomUUID().slice(0, 8)
  const p = pty.spawn(CLAUDE, [], { name: 'xterm-256color', cols, rows, cwd, env: childEnv() })
  const s = { id, cwd, pty: p, buf: '', clients: new Set(), lastOutput: Date.now(), exited: null, started: Date.now() }
  p.onData(data => {
    s.lastOutput = Date.now()
    s.buf += data
    if (s.buf.length > SCROLLBACK_BYTES) s.buf = s.buf.slice(-SCROLLBACK_BYTES)
    for (const ws of s.clients) ws.send(JSON.stringify({ type: 'output', data }))
  })
  p.onExit(({ exitCode }) => {
    s.exited = exitCode
    for (const ws of s.clients) ws.send(JSON.stringify({ type: 'exit', code: exitCode }))
  })
  sessions.set(id, s)
  return s
}

const summary = s => ({
  id: s.id, cwd: s.cwd, started: s.started, exited: s.exited,
  idleMs: Date.now() - s.lastOutput,
})

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/addon-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
}

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const file = STATIC[url.pathname]
  if (req.method === 'GET' && file) {
    res.writeHead(200, { 'content-type': file[1] })
    return fs.createReadStream(path.join(HERE, file[0])).pipe(res)
  }
  if (url.pathname === '/api/sessions' && req.method === 'GET') return json(res, 200, [...sessions.values()].map(summary))
  if (url.pathname === '/api/sessions' && req.method === 'POST') {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      try {
        const { cwd, cols, rows } = JSON.parse(body || '{}')
        const dir = cwd || process.cwd()
        if (!fs.existsSync(dir)) return json(res, 400, { error: `no such folder: ${dir}` })
        json(res, 201, summary(spawnSession(dir, cols, rows)))
      } catch (e) { json(res, 500, { error: String(e) }) }
    })
    return
  }
  const m = url.pathname.match(/^\/api\/sessions\/(\w+)$/)
  if (m && req.method === 'DELETE') {
    const s = sessions.get(m[1])
    if (!s) return json(res, 404, { error: 'unknown session' })
    try { s.pty.kill() } catch {}
    sessions.delete(s.id)
    return json(res, 200, { ok: true })
  }
  res.writeHead(404).end()
})

const wss = new WebSocketServer({ server, path: '/ws' })
wss.on('connection', (ws, req) => {
  const id = new URL(req.url, 'http://x').searchParams.get('session')
  const s = sessions.get(id)
  if (!s) return ws.close(4004, 'unknown session')
  s.clients.add(ws)
  // Replay scrollback so a reload or second tab sees the session as it is.
  ws.send(JSON.stringify({ type: 'output', data: s.buf }))
  if (s.exited !== null) ws.send(JSON.stringify({ type: 'exit', code: s.exited }))
  ws.on('message', raw => {
    const msg = JSON.parse(String(raw))
    if (s.exited !== null) return
    if (msg.type === 'input') s.pty.write(msg.data)
    else if (msg.type === 'resize' && msg.cols > 0 && msg.rows > 0) s.pty.resize(msg.cols, msg.rows)
  })
  ws.on('close', () => s.clients.delete(ws))
})

// ConPTY handles keep Node alive, so kill every session on the way out.
function shutdown() {
  for (const s of sessions.values()) { try { s.pty.kill() } catch {} }
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

server.listen(PORT, '127.0.0.1', () => console.log(`SPIKE: http://127.0.0.1:${PORT}  (spawning ${CLAUDE})`))
