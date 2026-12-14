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
import { PluginAbilities } from '../server/plugins/abilities.ts'
import { PluginAsks } from '../server/plugins/asks.ts'
import { PluginCommands } from '../server/plugins/commands.ts'
import { OpenPlugins } from '../server/plugins/pages.ts'
import { PluginStore } from '../server/plugins/store.ts'
import { readWork, workDir } from '../server/plugins/work.ts'
import type { PickOutcome } from '../server/pick-folder.ts'
import { fakeLaunch, tmpHome } from './helpers.ts'
import { waitFor } from './wait.ts'

export const TOKEN = 'test-token'

/**
 * Reads an SSE response body (fetch + reader), keeps every `data:` event in order and each feature's latest state. When
 * the stream ends, or a session exits with a non-zero code, every wait still pending (and any later one) rejects.
 */
export class SseReader {
  readonly events: ServerEvent[] = []
  ended = false
  /** Each feature's latest state: from the snapshot, then `feature.updated` and `feature.removed`. */
  readonly features = new Map<string, FeatureView>()
  private readonly abort = new AbortController()
  /** Aborted, with why as an Error, once nothing more can be waited for. */
  private readonly failed = new AbortController()

  static async open(base: string, init: { token?: string; query?: string; page?: string } = {}): Promise<{ status: number; reader: SseReader }> {
    const r = new SseReader()
    const res = await fetch(`${base}/api/events${init.query ?? ''}`, {
      headers: { ...(init.token === undefined ? {} : { 'x-sennit-token': init.token }), ...(init.page === undefined ? {} : { 'x-sennit-page': init.page }) },
      signal: r.abort.signal,
    })
    if (res.status === 200 && res.body) void r.pump(res.body)
    else r.end()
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
          if (data) this.take(JSON.parse(data) as ServerEvent)
        }
      }
    } catch {
      // aborted, or the server closed the connection
    }
    this.end()
  }

  private take(e: ServerEvent): void {
    this.events.push(e)
    if (e.type === 'snapshot') for (const f of e.snapshot.features ?? []) this.features.set(f.id, f)
    else if (e.type === 'feature.updated') this.features.set(e.feature.id, e.feature)
    else if (e.type === 'feature.removed') this.features.delete(e.featureId)
    else if (e.type === 'session.event' && e.envelope.event.type === 'session.exited') {
      const { code, reason } = e.envelope.event
      // A session Sennit stopped may report any code; one that ended on its own must end cleanly.
      if (code !== 0 && reason !== 'stopped') this.fail(`session ${e.sessionId} ${reason}`)
    }
  }

  private end(): void {
    this.ended = true
    this.fail('the event stream ended')
  }

  private fail(why: string): void {
    if (!this.failed.signal.aborted) this.failed.abort(new Error(why))
  }

  /** Waits for `get`; gives up, naming `what` and why, once the reader has failed. */
  private wait<T>(get: () => T | undefined, what: string): Promise<T> {
    return waitFor(get, what, { signal: this.failed.signal }).catch((err: unknown) => {
      const reason: unknown = this.failed.signal.reason
      throw err instanceof Error && err === reason ? new Error(`gave up waiting for ${what}: ${err.message}`) : err
    })
  }

  /** The latest state of feature `id` once it satisfies `pred` (at once when it already does), whenever its event came. */
  feature(id: string, pred: (f: FeatureView) => boolean, what: string): Promise<FeatureView> {
    return this.wait(() => {
      const f = this.features.get(id)
      return f && pred(f) ? f : undefined
    }, what)
  }

  /** Where the next `next` starts looking: just after the event the last one returned. */
  private cursor = 0

  /** The first event (at or after `from`, by default after the last match) matching `pred`. */
  next<T extends ServerEvent>(pred: (e: ServerEvent) => e is T, what: string, from?: number): Promise<T>
  next(pred: (e: ServerEvent) => boolean, what: string, from?: number): Promise<ServerEvent>
  next(pred: (e: ServerEvent) => boolean, what: string, from = this.cursor): Promise<ServerEvent> {
    return this.wait(() => {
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
  const pluginStore = new PluginStore(db)
  const pluginAsks = new PluginAsks((e) => hub.broadcast(e))
  const pluginAbilities = new PluginAbilities({
    store: pluginStore,
    asks: pluginAsks,
    projectPath: (id) => projects.get(id)?.path,
    workManifest: async (id) => {
      const read = await readWork(workDir(home, id))
      return read.ok ? read.manifest : undefined
    },
    onPluginsChanged: () => hub.broadcast({ type: 'plugins', plugins: pluginStore.list() }),
    commands: new PluginCommands(),
  })
  // A stand-in for the watchers: routes tests read `calls`.
  const openPlugins = new OpenPlugins({ onLastClosed: () => {} })
  const pluginWork = { calls: [] as string[], watch(id: string) { this.calls.push(`watch ${id}`) }, unwatch(id: string) { this.calls.push(`unwatch ${id}`) } }
  const hub = new SseHub(() => ({ projects: projects.list(), sessions: manager.list(), decisions: inbox.list(), settings, health: HEALTH, homeDir: os.homedir(), features: workflowStub.features, plugins: pluginStore.list(), pluginAsks: pluginAsks.list(), drafts: manager.drafts() }), undefined, (pageId) => openPlugins.dropPage(pageId))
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
    plugins: pluginStore,
    pluginAbilities,
    pluginAsks,
    openPlugins,
    pluginWork,
    home: () => home,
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

  async function events(page?: string): Promise<SseReader> {
    const { status, reader } = await SseReader.open(base, { token: TOKEN, ...(page === undefined ? {} : { page }) })
    if (status !== 200) throw new Error(`GET /api/events answered ${status}`)
    readers.push(reader)
    return reader
  }

  let pages = 0
  /** A page with a live event stream that has announced the plugin: the state a plugin's frame is in when it calls. */
  async function openPage(pluginId: string, projectId: string): Promise<{ page: string; headers: Record<string, string>; reader: SseReader }> {
    const page = `test-page-${++pages}-${Math.random().toString(36).slice(2, 10)}`
    const reader = await events(page)
    const headers = { 'x-sennit-page': page }
    const res = await api('POST', '/api/page/plugin', { open: { pluginId, projectId, besideSessionId: null } }, headers)
    if (res.status !== 200) throw new Error(`POST /api/page/plugin answered ${res.status}`)
    return { page, headers, reader }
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

  return { home, projectDir, projects, inbox, hub, pluginStore, pluginAsks, pluginWork, manager, app, workflow: workflowStub, picker, calls, server, base, api, events, openPage, close, getSettings: () => settings }
}

export type TestServer = Awaited<ReturnType<typeof startTestServer>>
