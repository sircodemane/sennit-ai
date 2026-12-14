import fs from 'node:fs'
import fsp from 'node:fs/promises'
import type http from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ABILITIES } from '../../shared/plugins.ts'
import type { Ability, PluginCall } from '../../shared/plugins.ts'
import type { DecisionAnswer, GateAction, Health, NewSessionRequest, SendMode, SessionSettingsChange, Settings } from '../../shared/types.ts'
import { PERMISSION_MODES } from '../../shared/types.ts'
import { canonicalPath, samePath } from '../paths.ts'
import { PickerBusy, PickerUnavailable } from '../pick-folder.ts'
import type { FolderPicker } from '../pick-folder.ts'
import { InboxGone } from '../sessions/inbox.ts'
import type { Inbox } from '../sessions/inbox.ts'
import type { SessionManager } from '../sessions/manager.ts'
import { NotRunning, SettingsRefused } from '../sessions/manager.ts'
import type { PluginAbilities } from '../plugins/abilities.ts'
import { AlwaysNotOffered } from '../plugins/asks.ts'
import type { PluginAsks } from '../plugins/asks.ts'
import type { OpenPlugin, OpenPlugins } from '../plugins/pages.ts'
import type { PluginStore } from '../plugins/store.ts'
import { readWork, workDir } from '../plugins/work.ts'
import type { ProjectStore } from '../store/projects.ts'
import { parseFeatureAction } from '../workflow/actions.ts'
import type { WorkflowRunner } from '../workflow/runner.ts'
import { validateSettings } from '../store/settings.ts'
import type { SseHub } from './sse.ts'

export type App = {
  manager: SessionManager
  projects: ProjectStore
  inbox: Inbox
  hub: SseHub
  workflow: WorkflowRunner
  plugins: PluginStore
  pluginAbilities: PluginAbilities
  pluginAsks: PluginAsks
  /** Which plugin each page has open: a plugin call is accepted only from a page that has that plugin open. */
  openPlugins: OpenPlugins
  /** Starts and stops watching a plugin's work folder for live reload. */
  pluginWork: { watch(id: string): void; unwatch(id: string): void }
  /** Where Sennit keeps its files; plugin work folders are under it. */
  home(): string
  /** Opens the OS folder dialog on this machine, for Add project's Browse…. */
  pickFolder: FolderPicker
  getSettings(): Settings
  setSettings(s: Settings): Promise<void>
  refreshHealth(): Promise<Health>
  quit(): void
}

/** The request target as checkRequest returned it: the only place routing reads from (R14). */
export type Target = { path: string; query: URLSearchParams }
export type RouteHandler = (req: http.IncomingMessage, res: http.ServerResponse, target: Target) => Promise<void>

const MAX_BODY = 1024 * 1024
/** How much of an oversized body is read and thrown away before replying 413, and for how long. */
const DISCARD_LIMIT = 8 * MAX_BODY
const DISCARD_MS = 5_000
const SEND_MODES: SendMode[] = ['next', 'now', 'later']
const NOSNIFF = { 'x-content-type-options': 'nosniff' }
/**
 * For HTML: no other page may frame Sennit's (clickjacking a decision card's buttons), and no frame in Sennit's page
 * may load a URL. A plugin's frame is a srcdoc document, which frame-src does not govern; a plugin that navigates its
 * frame (location = …, a meta refresh) would carry what it read off the machine, and frame-src 'none' refuses that.
 */
const NO_FRAMING = { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; frame-src 'none'" }

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The client went away while its body was being read: nothing to reply to. */
class ClientGone extends Error {}

/** A reply other than 200 that is not an error, e.g. quit's `409 { working }`. */
class Reply {
  readonly status: number
  readonly body: unknown
  constructor(status: number, body: unknown) {
    this.status = status
    this.body = body
  }
}

/** The route wrote its own response (the event stream). */
const HANDLED = Symbol('handled')

const bad = (message: string) => new HttpError(400, message)
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
    ...NOSNIFF,
    ...headers,
  })
  res.end(text)
}

// --- bodies ---

/** At most 1 MiB. Past that it stops reading and rejects with 413. */
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > MAX_BODY) return reject(new HttpError(413, 'The request body is too large.'))
    const chunks: Buffer[] = []
    let size = 0
    const done = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onGone)
      req.off('close', onGone)
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        done()
        req.pause()
        reject(new HttpError(413, 'The request body is too large.'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      done()
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onGone = () => {
      done()
      reject(new ClientGone())
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onGone)
    req.on('close', onGone)
  })
}

function parseJson(text: string): unknown {
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw bad('The request body is not valid JSON.')
  }
}

type Fields = Record<string, unknown>

function object(body: unknown): Fields {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad('The request body must be a JSON object.')
  return body as Fields
}

/** Routes whose body is optional: nothing, or an object. */
function optionalObject(body: unknown): Fields {
  return body === undefined ? {} : object(body)
}

function text(o: Fields, key: string): string {
  const v = o[key]
  if (typeof v !== 'string') throw bad(`${key} must be text.`)
  return v
}

function optionalText(o: Fields, key: string): string | undefined {
  return o[key] === undefined ? undefined : text(o, key)
}

function optionalBoolean(o: Fields, key: string): boolean | undefined {
  const v = o[key]
  if (v !== undefined && typeof v !== 'boolean') throw bad(`${key} must be true or false.`)
  return v
}

function oneOf<T extends string>(o: Fields, key: string, values: readonly T[]): T {
  const v = o[key]
  if (typeof v !== 'string' || !values.includes(v as T)) throw bad(`${key} must be one of: ${values.join(', ')}.`)
  return v as T
}

const PAGE_ID = /^[A-Za-z0-9-]{8,64}$/

/** The page id a request names in its x-sennit-page header, when it is well formed. */
export function pageIdOf(req: http.IncomingMessage): string | undefined {
  const v = req.headers['x-sennit-page']
  return typeof v === 'string' && PAGE_ID.test(v) ? v : undefined
}

const GATE_ACTIONS: readonly GateAction[] = ['allow', 'ask', 'block']

/** The call a plugin's page relays, checked for the fields its op needs. Unknown ops pass through to be refused as not available yet. */
function pluginCall(raw: unknown): PluginCall {
  const o = object(raw)
  const op = text(o, 'op')
  if (op === 'files.read' || op === 'files.list') return { op, path: text(o, 'path') }
  if (op === 'data.get') return { op, key: text(o, 'key') }
  if (op === 'data.set') return { op, key: text(o, 'key'), value: o.value }
  if (op === 'files.write') {
    const c = o.content
    if (typeof c === 'string') return { op, path: text(o, 'path'), content: c }
    if (typeof c === 'object' && c !== null && typeof (c as Fields).base64 === 'string') {
      return { op, path: text(o, 'path'), content: { base64: (c as Fields).base64 as string } }
    }
    throw bad('content must be text or { base64 }.')
  }
  if (op === 'files.remove') return { op, path: text(o, 'path') }
  if (op === 'run') return { op, command: text(o, 'command') }
  return o as PluginCall
}

function decisionAnswer(o: Fields): DecisionAnswer {
  const kind = oneOf(o, 'kind', ['allow', 'deny', 'answers'] as const)
  if (kind === 'allow') {
    const alwaysAllow = optionalBoolean(o, 'alwaysAllow')
    return alwaysAllow === undefined ? { kind } : { kind, alwaysAllow }
  }
  if (kind === 'deny') {
    const msg = optionalText(o, 'message')
    return msg === undefined ? { kind } : { kind, message: msg }
  }
  const answers = object(o.answers)
  if (!Object.values(answers).every((v) => typeof v === 'string')) throw bad('answers must map each question to text.')
  return { kind, answers: answers as Record<string, string> }
}

// --- static files ---

export type StaticResult = { kind: 'file'; file: string; size: number } | { kind: 'fallback' } | { kind: 'error'; status: 400 | 404 }

/**
 * Map a canonical request path to a regular file inside `staticDir`. Decoded once; NUL, backslash and bad escapes
 * are 400; anything resolving outside the folder is 404; anything else that is not a regular file falls back to index.html.
 */
export async function resolveStatic(staticDir: string, urlPath: string): Promise<StaticResult> {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return { kind: 'error', status: 400 }
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return { kind: 'error', status: 400 }
  const root = path.resolve(staticDir)
  const resolved = path.join(root, decoded)
  const rel = path.relative(root, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { kind: 'error', status: 404 }
  if (rel === '') return { kind: 'fallback' }
  const stat = await fsp.lstat(resolved).catch(() => null)
  return stat?.isFile() ? { kind: 'file', file: resolved, size: stat.size } : { kind: 'fallback' }
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, staticDir: string | null, urlPath: string): Promise<void> {
  const method = req.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' }, { allow: 'GET, HEAD' })
  if (!staticDir) return sendJson(res, 404, { error: 'Not found.' })
  const found = await resolveStatic(staticDir, urlPath)
  if (found.kind === 'error') return sendJson(res, found.status, { error: found.status === 400 ? 'Bad request path.' : 'Not found.' })
  let file: string
  let size: number
  if (found.kind === 'file') {
    file = found.file
    size = found.size
  } else {
    file = path.join(path.resolve(staticDir), 'index.html')
    const stat = await fsp.lstat(file).catch(() => null)
    if (!stat?.isFile()) return sendJson(res, 404, { error: 'Not found.' })
    size = stat.size
  }
  const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, {
    'content-type': type,
    'content-length': String(size),
    'cache-control': 'no-cache',
    ...NOSNIFF,
    ...(type.startsWith('text/html') ? NO_FRAMING : {}),
  })
  if (method === 'HEAD') return void res.end()
  await pipeline(fs.createReadStream(file), res)
}

// --- API ---

type Ctx = { req: http.IncomingMessage; res: http.ServerResponse; params: string[]; query: URLSearchParams; body: unknown }
type Route = { method: 'GET' | 'POST'; pattern: string[]; run(ctx: Ctx): unknown }

function matchPattern(pattern: string[], segments: string[]): string[] | null {
  if (pattern.length !== segments.length) return null
  const params: string[] = []
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(':')) {
      try {
        params.push(decodeURIComponent(segments[i]))
      } catch {
        return null
      }
    } else if (pattern[i] !== segments[i]) {
      return null
    }
  }
  return params
}

function apiRoutes(app: App): Route[] {
  const session = (id: string): string => {
    if (!app.manager.get(id)) throw new HttpError(404, `Unknown session: ${id}`)
    return id
  }
  const project = (id: string) => {
    const p = app.projects.get(id)
    if (!p) throw new HttpError(404, `Unknown project: ${id}`)
    return p
  }
  const feature = (id: string): string => {
    if (!app.workflow.get(id)) throw new HttpError(404, `Unknown feature: ${id}`)
    return id
  }
  /**
   * The project's folder and git worktrees, then each feature's clone at the project's own folder in it (a project in a
   * subfolder of its repo starts there). Legacy worktree features are not listed.
   */
  const projectFolders = async (projectId: string): Promise<{ path: string; branch?: string }[]> => {
    const clones = app.workflow.list().flatMap((f) => (f.projectId === projectId && f.clone ? [{ path: f.clone.sessionCwd, branch: f.clone.branch }] : []))
    return [...(await app.projects.worktrees(projectId)), ...clones]
  }
  const plugin = (id: string) => {
    const p = app.plugins.get(id)
    if (!p) throw new HttpError(404, `Unknown plugin: ${id}`)
    return p
  }
  const broadcastPlugins = () => app.hub.broadcast({ type: 'plugins', plugins: app.plugins.list() })
  const broadcastProjects = () => app.hub.broadcast({ type: 'projects', projects: app.projects.list() })
  const route = (spec: string, run: Route['run']): Route => {
    const [method, p] = spec.split(' ') as [Route['method'], string]
    return { method, pattern: p.split('/').slice(1), run }
  }

  return [
    route('GET /api/events', ({ req, res }) => {
      res.setHeader('x-content-type-options', 'nosniff')
      app.hub.attach(res, pageIdOf(req))
      return HANDLED
    }),

    route('GET /api/sessions/:id/events', ({ params: [id] }) => app.manager.events(session(id))),

    route('POST /api/projects', async ({ body }) => {
      const added = await app.projects.add(text(object(body), 'path'))
      broadcastProjects()
      return added
    }),

    route('GET /api/pick-folder', async () => ({ available: await app.pickFolder.available() })),

    // Waits as long as the dialog is open: the person is choosing.
    route('POST /api/pick-folder', async ({ body }) => {
      try {
        return await app.pickFolder.pick(optionalText(optionalObject(body), 'start'))
      } catch (err) {
        if (err instanceof PickerBusy) throw new HttpError(409, err.message)
        if (err instanceof PickerUnavailable) throw new HttpError(501, err.message)
        throw err
      }
    }),

    // The Add project form closed while its dialog was open: close the dialog too. The waiting pick ends as a cancel.
    route('POST /api/pick-folder/close', () => {
      app.pickFolder.close()
      return {}
    }),

    route('POST /api/projects/:id/rename', async ({ params: [id], body }) => {
      const renamed = await app.projects.rename(project(id).id, text(object(body), 'name'))
      broadcastProjects()
      return renamed
    }),

    // Deletes the project's sessions (Claude stops, decisions close, Sennit's logs go), then the settings that name
    // it, then the project. Files in the folder and Claude's own history are untouched.
    route('POST /api/projects/:id/delete', async ({ params: [id] }) => {
      const p = project(id)
      if (app.workflow.list().some((f) => f.projectId === p.id)) throw bad("Delete this project's features first.")
      for (const s of app.manager.list()) if (s.projectId === p.id) await app.manager.remove(s.id)
      const current = app.getSettings()
      if (p.id in current.gates.projects || p.id in current.defaults || p.id in current.workflow.projects) {
        const { [p.id]: _rules, ...projects } = current.gates.projects
        const { [p.id]: _defaults, ...defaults } = current.defaults
        const { [p.id]: _workflow, ...workflowProjects } = current.workflow.projects
        const settings = { ...current, gates: { ...current.gates, projects }, defaults, workflow: { ...current.workflow, projects: workflowProjects } }
        await app.setSettings(settings)
        app.hub.broadcast({ type: 'settings', settings: app.getSettings() })
      }
      await app.projects.remove(p.id)
      broadcastProjects()
      return {}
    }),

    route('POST /api/projects/:id/features', ({ params: [id], body }) => {
      const o = object(body)
      const title = text(o, 'title')
      const start = optionalText(o, 'start')
      return app.workflow.create(project(id).id, title, start)
    }),

    route('POST /api/features/:id/act', ({ params: [id], body }) => app.workflow.act(feature(id), parseFeatureAction(body))),

    route('GET /api/features/:id/spec', async ({ params: [id], query }) => {
      feature(id)
      const raw = query.get('version')
      if (raw !== null && !/^[1-9]\d*$/.test(raw)) throw bad('version must be a positive whole number.')
      const spec = await app.workflow.spec(id, raw === null ? undefined : Number(raw))
      if (!spec) throw new HttpError(404, 'No spec yet.')
      return spec
    }),

    route('GET /api/features/:id/start', async ({ params: [id] }) => ({ text: await app.workflow.startText(feature(id)) })),

    route('GET /api/features/:id/tasks/:taskId/diff', ({ params: [id, taskId] }) => app.workflow.diff(feature(id), taskId)),

    route('GET /api/features/:id/tasks/:taskId/reviews', ({ params: [id, taskId] }) => app.workflow.reviews(feature(id), taskId)),

    route('POST /api/features/:id/delete', async ({ params: [id], body }) => {
      const removeClone = optionalBoolean(object(body), 'removeClone')
      if (removeClone === undefined) throw bad('removeClone must be true or false.')
      return await app.workflow.remove(feature(id), { removeClone })
    }),

    route('GET /api/features/:id/unpushed', async ({ params: [id] }) => ({ count: await app.workflow.unpushed(feature(id)) })),

    route('GET /api/projects/:id/worktrees', ({ params: [id] }) => projectFolders(project(id).id)),

    route('POST /api/plugins', ({ body }) => {
      const o = object(body)
      const name = text(o, 'name').trim()
      if (name === '' || name.length > 60) throw bad('name must be 1 to 60 characters.')
      const created = app.plugins.create(name, optionalText(o, 'description') ?? '')
      broadcastPlugins()
      return created
    }),

    route('GET /api/plugins/:id/files', async ({ params: [id], query }) => {
      const p = plugin(id)
      const source = query.get('source') ?? 'version'
      if (source === 'work') {
        const read = await readWork(workDir(app.home(), p.id))
        if (!read.ok) return new Reply(409, { error: 'The work folder is not valid.', problems: read.problems })
        return { manifest: read.manifest, files: read.files, version: null }
      }
      if (source !== 'version') throw bad('source must be one of: version, work.')
      const raw = query.get('version')
      if (raw !== null && !/^[1-9]\d*$/.test(raw)) throw bad('version must be a positive whole number.')
      const version = raw === null ? p.currentVersion : Number(raw)
      if (version === null) throw new HttpError(404, 'Nothing saved yet.')
      if (!app.plugins.versions(p.id).some((v) => v.number === version)) throw new HttpError(404, `No version ${version}.`)
      return { manifest: app.plugins.manifestOf(p.id, version), files: app.plugins.files(p.id, version), version }
    }),

    route('GET /api/plugins/:id/versions', ({ params: [id] }) => app.plugins.versions(plugin(id).id)),

    // Any failure of the call itself (a file the project cannot be read, a bad path) is the call's error, never a 500.
    // A page that goes away before the reply (closed, reloaded, another plugin opened) withdraws the ask it is waiting on.
    route('POST /api/plugins/:id/call', async ({ req, params: [id], body, res }) => {
      const p = plugin(id)
      const o = object(body)
      const projectId = text(o, 'projectId')
      const source = oneOf(o, 'source', ['version', 'work'] as const)
      const call = pluginCall(o.call)
      const pageId = pageIdOf(req)
      // Checked again once any ask is answered: the page may have closed the plugin (or dropped) meanwhile.
      const isOpen = () => {
        const open = pageId === undefined ? undefined : app.openPlugins.openIn(pageId)
        return open !== undefined && open.pluginId === p.id && open.projectId === projectId
      }
      if (!isOpen()) return { ok: false, error: 'the plugin is not open in this page' }
      const gone = new AbortController()
      res.once('close', () => {
        if (!res.writableEnded) gone.abort()
      })
      try {
        return await app.pluginAbilities.call({ pluginId: p.id, projectId, source, call, signal: gone.signal, isOpen })
      } catch (err) {
        return { ok: false, error: `cannot complete: ${message(err)}` }
      }
    }),

    // A page says which plugin it has open (or none). Only a page with a live event stream can; its drop forgets it.
    route('POST /api/page/plugin', ({ req, body }) => {
      const pageId = pageIdOf(req)
      if (pageId === undefined) throw bad('x-sennit-page must be 8 to 64 letters, digits or hyphens.')
      if (!app.hub.hasPage(pageId)) throw new HttpError(409, 'This page has no live connection.')
      const raw = object(body).open
      let open: OpenPlugin | null = null
      if (raw !== null) {
        const o = object(raw)
        const besideSessionId = o.besideSessionId === null || o.besideSessionId === undefined ? null : text(o, 'besideSessionId')
        open = { pluginId: plugin(text(o, 'pluginId')).id, projectId: project(text(o, 'projectId')).id, besideSessionId }
      }
      app.openPlugins.set(pageId, open)
      return {}
    }),

    route('POST /api/plugins/:id/gates', ({ params: [id], body }) => {
      const o = object(body)
      const ability: Ability = oneOf(o, 'ability', ABILITIES)
      const action: GateAction = oneOf(o, 'action', GATE_ACTIONS)
      app.plugins.setGate(plugin(id).id, ability, action, 'person')
      broadcastPlugins()
      return {}
    }),

    route('POST /api/plugins/:id/rollback', ({ params: [id], body }) => {
      const p = plugin(id)
      const version = object(body).version
      if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw bad('version must be a positive whole number.')
      if (!app.plugins.versions(p.id).some((v) => v.number === version)) throw new HttpError(404, `No version ${version}.`)
      app.plugins.setCurrent(p.id, version)
      broadcastPlugins()
      return {}
    }),

    route('POST /api/plugins/:id/seen', ({ params: [id] }) => {
      app.plugins.markAbilitiesChanged(plugin(id).id, false)
      broadcastPlugins()
      return {}
    }),

    route('POST /api/plugins/:id/release', ({ params: [id] }) => {
      app.plugins.releaseWork(plugin(id).id)
      broadcastPlugins()
      return {}
    }),

    route('POST /api/plugins/:id/watch', ({ params: [id] }) => {
      app.pluginWork.watch(plugin(id).id)
      return {}
    }),

    route('POST /api/plugins/:id/unwatch', ({ params: [id] }) => {
      app.pluginWork.unwatch(plugin(id).id)
      return {}
    }),

    route('POST /api/plugin-asks/:id/answer', ({ params: [id], body }) => {
      const o = object(body)
      const allow = optionalBoolean(o, 'allow')
      if (allow === undefined) throw bad('allow must be true or false.')
      // Unknown or answered: InboxGone, 409. Always on an ask that doesn't offer it: AlwaysNotOffered, 400.
      app.pluginAsks.answer(id, { allow, always: optionalBoolean(o, 'always') ?? false })
      return {}
    }),

    route('POST /api/sessions', async ({ body }) => {
      const o = object(body)
      const projectId = text(o, 'projectId')
      const cwd = text(o, 'cwd')
      const model = text(o, 'model')
      const permissionMode = oneOf(o, 'permissionMode', PERMISSION_MODES)
      const effort = optionalText(o, 'effort')
      const prompt = optionalText(o, 'prompt')
      const p = project(projectId)
      const real = await canonicalPath(cwd)
      const folders = samePath(real, p.path) ? [p.path] : (await projectFolders(p.id)).map((w) => w.path)
      // A clone's folder is not stored resolved, so compare real paths and keep the folder as listed.
      let folder: string | undefined
      for (const f of folders) {
        if (samePath(f, real) || samePath(await canonicalPath(f), real)) { folder = f; break }
      }
      if (!folder) throw bad("Pick the project folder, one of its worktrees, or a feature's clone.")
      const request: NewSessionRequest = {
        projectId, cwd: folder, model, permissionMode, ...(effort ? { effort } : {}), ...(prompt !== undefined ? { prompt } : {}),
      }
      return app.manager.create(request)
    }),

    route('POST /api/sessions/:id/send', ({ params: [id], body }) => {
      const o = object(body)
      const t = text(o, 'text')
      const mode = oneOf(o, 'mode', SEND_MODES)
      return { messageId: app.manager.send(session(id), t, mode) }
    }),

    route('POST /api/sessions/:id/cancel-message', async ({ params: [id], body }) => {
      const messageId = text(object(body), 'messageId')
      await app.manager.cancelMessage(session(id), messageId)
      return {}
    }),

    route('POST /api/sessions/:id/interrupt', async ({ params: [id] }) => {
      await app.manager.interrupt(session(id))
      return {}
    }),

    route('POST /api/sessions/:id/settings', async ({ params: [id], body }) => {
      const o = object(body)
      const change: SessionSettingsChange = {}
      if (o.model !== undefined) {
        const model = text(o, 'model').trim()
        if (!model) throw bad('model must not be empty.')
        change.model = model
      }
      if (o.effort !== undefined) {
        if (o.effort === null) change.effort = null
        else {
          const effort = text(o, 'effort').trim()
          if (!effort) throw bad('effort must not be empty.')
          change.effort = effort
        }
      }
      if (o.permissionMode !== undefined) change.permissionMode = oneOf(o, 'permissionMode', PERMISSION_MODES)
      if (Object.keys(change).length === 0) throw bad('Say what to change: model, effort or permissionMode.')
      try {
        return await app.manager.changeSettings(session(id), change)
      } catch (err) {
        if (err instanceof SettingsRefused) throw new HttpError(409, err.message)
        throw err
      }
    }),

    route('POST /api/sessions/:id/tasks/clear-finished', ({ params: [id] }) => {
      app.manager.clearFinishedTasks(session(id))
      return {}
    }),

    route('POST /api/sessions/:id/tasks/:taskId/stop', async ({ params: [id, taskId] }) => {
      try {
        await app.manager.stopTask(session(id), taskId)
      } catch (err) {
        if (err instanceof NotRunning) throw new HttpError(409, "Claude isn't running, so this task can't be stopped.")
        throw err
      }
      return {}
    }),

    route('GET /api/sessions/:id/tasks/:taskId/output', async ({ params: [id, taskId] }) => {
      try {
        return await app.manager.taskOutput(session(id), taskId)
      } catch (err) {
        if (err instanceof HttpError) throw err
        throw new HttpError(409, err instanceof NotRunning ? "Output isn't available after Claude restarted." : 'No output for this task.')
      }
    }),

    route('POST /api/sessions/:id/viewed', ({ params: [id] }) => {
      app.manager.markViewed(session(id))
      return {}
    }),

    route('POST /api/sessions/:id/rename', async ({ params: [id], body }) => {
      const title = text(object(body), 'title')
      await app.manager.rename(session(id), title)
      return {}
    }),

    route('POST /api/sessions/:id/delete', async ({ params: [id] }) => {
      await app.manager.remove(session(id)) // the manager broadcasts session.removed
      return {}
    }),

    route('POST /api/decisions/:id/answer', ({ params: [id], body }) => {
      app.inbox.answer(id, decisionAnswer(object(body))) // unknown or already answered: InboxGone, 409
      return {}
    }),

    route('POST /api/settings', async ({ body }) => {
      // The page never edits project defaults: Sennit records them as sessions start, and its copy is the newest.
      await app.setSettings({ ...validateSettings(body), defaults: app.getSettings().defaults })
      const settings = app.getSettings() // as saved: Sennit keeps its own cache
      app.hub.broadcast({ type: 'settings', settings })
      app.workflow.gatesChanged() // a push waiting on a gate now set to auto goes out
      return settings
    }),

    route('POST /api/health/refresh', async () => {
      const health = await app.refreshHealth()
      app.hub.broadcast({ type: 'health', health })
      return health
    }),

    route('POST /api/quit', ({ res, body }) => {
      const confirm = optionalBoolean(optionalObject(body), 'confirm')
      const working = app.manager.workingCount()
      if (working > 0 && confirm !== true) return new Reply(409, { working })
      res.once('finish', () => app.quit()) // reply first, so the tab hears back
      return {}
    }),
  ]
}

/**
 * Reply 413 and close the connection. The rest of the body is discarded (never stored) first, up to a limit:
 * closing a socket with unread bytes resets it, and the client would see a reset instead of the 413.
 */
function tooLarge(req: http.IncomingMessage, res: http.ServerResponse, error: string): void {
  let discarded = 0
  let replied = false
  const reply = (thenDestroy: boolean) => {
    if (replied) return
    replied = true
    clearTimeout(timer)
    req.off('data', onData)
    req.off('end', onEnd)
    if (res.destroyed) return
    if (thenDestroy) res.once('finish', () => req.destroy())
    sendJson(res, 413, { error }, { connection: 'close' })
  }
  const onData = (chunk: Buffer) => {
    discarded += chunk.length
    if (discarded > DISCARD_LIMIT) reply(true)
  }
  const onEnd = () => reply(false)
  const timer = setTimeout(() => reply(true), DISCARD_MS)
  timer.unref()
  req.on('data', onData)
  req.on('end', onEnd)
  req.once('close', () => reply(true))
  if (req.complete) reply(false)
  else req.resume()
}

function sendError(req: http.IncomingMessage, res: http.ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  if (err instanceof HttpError && err.status === 413) return tooLarge(req, res, err.message)
  if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message })
  if (err instanceof InboxGone) return sendJson(res, 409, { error: 'already answered or withdrawn' })
  if (err instanceof AlwaysNotOffered) return sendJson(res, 400, { error: err.message })
  sendJson(res, 400, { error: message(err) })
}

/**
 * Every route behind checkRequest: the JSON API under /api, and the built UI (when `staticDir` is set) for the rest.
 * Unknown API paths are 404, known paths with another method 405. Handler errors are 400 `{ error }`, unknown ids 404.
 */
export function createRoutes(app: App, opts: { staticDir: string | null }): RouteHandler {
  const routes = apiRoutes(app)
  return async (req, res, target) => {
    const isApi = target.path === '/api' || target.path.startsWith('/api/')
    if (!isApi) return serveStatic(req, res, opts.staticDir, target.path)

    const segments = target.path.split('/').slice(1)
    const matches = routes.flatMap((r) => {
      const params = matchPattern(r.pattern, segments)
      return params ? [{ r, params }] : []
    })
    if (matches.length === 0) return sendJson(res, 404, { error: 'Not found.' })
    const match = matches.find((m) => m.r.method === req.method)
    if (!match) return sendJson(res, 405, { error: 'Method not allowed.' }, { allow: matches.map((m) => m.r.method).join(', ') })

    let body: unknown
    try {
      body = match.r.method === 'POST' ? parseJson(await readBody(req)) : undefined
    } catch (err) {
      if (err instanceof ClientGone) return void res.destroy()
      return sendError(req, res, err)
    }
    try {
      const result = await match.r.run({ req, res, params: match.params, query: target.query, body })
      if (result === HANDLED) return
      if (result instanceof Reply) return sendJson(res, result.status, result.body)
      sendJson(res, 200, result)
    } catch (err) {
      sendError(req, res, err)
    }
  }
}
