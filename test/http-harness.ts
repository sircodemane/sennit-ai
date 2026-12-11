import os from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Health, ServerEvent, Settings } from '../shared/types.ts'
import type { App } from '../server/http/routes.ts'
import type { WorkflowRunner } from '../server/workflow/runner.ts'
import type { FeatureView } from '../shared/workflow.ts'
import { startHttpServer } from '../server/http/server.ts'
import { SseHub } from '../server/http/sse.ts'
import { Inbox } from '../server/sessions/inbox.ts'
import { SessionManager } from '../server/sessions/manager.ts'
import { ProjectStore } from '../server/store/projects.ts'
import { openStore } from '../server/db/migrations.ts'
import { loadSettings, saveSettings } from '../server/store/settings.ts'
import { PickerBusy } from '../server/pick-folder.ts'
import type { PickOutcome } from '../server/pick-folder.ts'
import { fakeLaunch, tmpHome } from './helpers.ts'

export const TOKEN = 'test-token'

export async function waitFor<T>(get: () => T | undefined | false | Promise<T | undefined | false>, what = 'condition', ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await get()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** Reads an SSE response body (fetch + reader) and keeps every `data:` event in order. */
export class SseReader {
  readonly events: ServerEvent[] = []
  ended = false
  private readonly abort = new AbortController()

  static async open(base: string, init: { token?: string; query?: string } = {}): Promise<{ status: number; reader: SseReader }> {
    const r = new SseReader()
    const res = await fetch(`${base}/api/events${init.query ?? ''}`, {
      headers: init.token === undefined ? {} : { 'x-sennit-token': init.token },
      signal: r.abort.signal,
    })
    if (res.status === 200 && res.body) void r.pump(res.body)
    else r.ended = true
    return { status: res.status, reader: r }
  }

  private async pump(body: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of body) {
        buf += decoder.decode(chunk, { stream: true })
        let at: number
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, at)
          buf = buf.slice(at + 2)
          const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')
          if (data) this.events.push(JSON.parse(data) as ServerEvent)
        }
      }
    } catch {
      // aborted, or the server closed the connection
    }
    this.ended = true
  }

  /** Where the next `next` starts looking: just after the event the last one returned. */
  private cursor = 0

  /** The first event (at or after `from`, by default after the last match) matching `pred`. */
  next<T extends ServerEvent>(pred: (e: ServerEvent) => e is T, what: string, from?: number): Promise<T>
  next(pred: (e: ServerEvent) => boolean, what: string, from?: number): Promise<ServerEvent>
  next(pred: (e: ServerEvent) => boolean, what: string, from = this.cursor): Promise<ServerEvent> {
    return waitFor(() => {
      const at = this.events.findIndex((e, i) => i >= from && pred(e))
      if (at < 0) return undefined
      this.cursor = at + 1
      return this.events[at]
    }, what)
  }

  close(): void {
    this.abort.abort()
  }
}

export type ApiResult = { status: number; headers: Headers; body: any }

const HEALTH: Health = {
  claude: { status: 'ok', path: 'claude', version: '2.1.337', message: 'Claude Code 2.1.337' },
  account: null,
  store: { path: 'store', writable: true },
}

/** A real HTTP server on port 0 over a real manager that runs the fake Claude (each start takes the next scenario). */
export async function startTestServer(opts: { scenarios?: string[]; staticDir?: string | null; port?: number } = {}) {
  const tmp = await tmpHome()
  const home = tmp.dir
  const projectDir = path.join(home, 'project')
  await fs.mkdir(projectDir, { recursive: true })
  const db = openStore(home)
  const projects = ProjectStore.load(db)
  let settings: Settings = loadSettings(db)
  const inbox = new Inbox()
  const transcripts: string[] = []
  const queue = [...(opts.scenarios ?? ['turn.json'])]
  let manager: SessionManager
  // A stand-in for the runner: routes tests set `features` and read `calls`.
  const workflowStub = {
    features: [] as FeatureView[],
    calls: [] as Array<{ method: string; args: unknown[] }>,
    list() { return this.features },
    get(id: string) { return this.features.find((f) => f.id === id) },
    async create(...args: unknown[]) { this.calls.push({ method: 'create', args }); return this.features[0] },
    async act(...args: unknown[]) { this.calls.push({ method: 'act', args }); return this.features[0] },
    async spec(...args: unknown[]) { this.calls.push({ method: 'spec', args }); return undefined as { version: number; markdown: string } | undefined },
    async startText(...args: unknown[]) { this.calls.push({ method: 'startText', args }); return 'start text' },
    async diff(...args: unknown[]) { this.calls.push({ method: 'diff', args }); return [] },
    async reviews(...args: unknown[]) { this.calls.push({ method: 'reviews', args }); return [] },
    removeResult: {} as { cloneError?: string },
    unpushedResult: 0,
    async unpushed(...args: unknown[]) { this.calls.push({ method: 'unpushed', args }); return this.unpushedResult },
    async remove(...args: unknown[]) { this.calls.push({ method: 'remove', args }); return this.removeResult },
    gatesChanged(...args: unknown[]) { this.calls.push({ method: 'gatesChanged', args }) },
  }
  const hub = new SseHub(() => ({ projects: projects.list(), sessions: manager.list(), decisions: inbox.list(), settings, health: HEALTH, homeDir: os.homedir(), features: workflowStub.features }))
  manager = new SessionManager({
    home,
    db,
    projects,
    settings: () => settings,
    saveCache: async (c) => { settings.cache = c },
    claudeCommand: async () => {
      const fake = fakeLaunch(queue.length > 1 ? queue.shift()! : queue[0])
      transcripts.push(fake.transcript)
      return fake
    },
    inbox,
    broadcast: (e) => hub.broadcast(e),
    branchOf: async () => undefined, // no git in the way of temp-dir cleanup
  })
  const calls = { quit: 0, refreshHealth: 0 }
  // A stand-in for the OS folder dialog: tests set availableResult and next, and read calls and closes. Like the real
  // picker, one dialog at a time, and close() ends the open one as a cancel.
  const picker = {
    availableResult: true,
    next: async (): Promise<PickOutcome> => ({ cancelled: true }),
    calls: [] as Array<string | undefined>,
    closes: 0,
  }
  let endOpenPick: (() => void) | undefined
  const app: App = {
    manager,
    projects,
    inbox,
    hub,
    workflow: workflowStub as unknown as WorkflowRunner,
    pickFolder: {
      available: async () => picker.availableResult,
      pick: async (start) => {
        if (endOpenPick) throw new PickerBusy()
        picker.calls.push(start)
        const closed = new Promise<PickOutcome>((resolve) => { endOpenPick = () => resolve({ cancelled: true }) })
        try {
          return await Promise.race([picker.next(), closed])
        } finally {
          endOpenPick = undefined
        }
      },
      close: () => {
        picker.closes++
        endOpenPick?.()
      },
    },
    getSettings: () => settings,
    setSettings: async (s) => {
      saveSettings(db, s)
      settings = s
    },
    refreshHealth: async () => {
      calls.refreshHealth++
      return HEALTH
    },
    quit: () => { calls.quit++ },
  }
  const server = await startHttpServer({ port: opts.port ?? 0, token: TOKEN, staticDir: opts.staticDir ?? null, app })
  const base = `http://127.0.0.1:${server.port}`
  const readers: SseReader[] = []

  async function api(method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
    const init: RequestInit = { method, headers: { 'x-sennit-token': TOKEN, ...headers } }
    if (method !== 'GET') {
      init.headers = { 'content-type': 'application/json', ...init.headers }
      if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body)
    }
    const res = await fetch(`${base}${route}`, init)
    const text = await res.text()
    let parsed: unknown = text
    try { parsed = JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, body: parsed }
  }

  async function events(): Promise<SseReader> {
    const { status, reader } = await SseReader.open(base, { token: TOKEN })
    if (status !== 200) throw new Error(`GET /api/events answered ${status}`)
    readers.push(reader)
    return reader
  }

  let closed = false
  async function close(): Promise<void> {
    if (closed) return
    closed = true
    for (const r of readers) r.close()
    await server.close()
    await manager.shutdown()
    db.close()
    for (const t of transcripts) await fs.rm(t, { force: true })
    await tmp.cleanup()
  }

  return { home, projectDir, projects, inbox, hub, manager, app, workflow: workflowStub, picker, calls, server, base, api, events, close, getSettings: () => settings }
}

export type TestServer = Awaited<ReturnType<typeof startTestServer>>
