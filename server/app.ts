import fs from 'node:fs'
import os from 'node:os'
import type { Health, Settings } from '../shared/types.ts'
import { resolveClaude as defaultResolveClaude } from './claude/binary.ts'
import { computeHealth } from './health.ts'
import type { App } from './http/routes.ts'
import { startHttpServer } from './http/server.ts'
import { SseHub } from './http/sse.ts'
import { Inbox } from './sessions/inbox.ts'
import { SessionManager } from './sessions/manager.ts'
import type { SessionManagerDeps } from './sessions/manager.ts'
import { dbFile } from './db/db.ts'
import { ensureImported } from './db/import-legacy.ts'
import type { Db } from './db/db.ts'
import { openStore } from './db/migrations.ts'
import { ProjectStore } from './store/projects.ts'
import { WorkflowRunner } from './workflow/runner.ts'
import { loadSettings, settingsWriter, validateSettings } from './store/settings.ts'

const TICK_MS = 60_000

export type SennitOptions = {
  home: string
  port: number
  token: string
  staticDir: string | null
  devOrigin?: string
  /** How to run `claude`. Default: what `resolveClaude(settings.claudePath)` finds, or its error text as the error. */
  claudeCommand?: SessionManagerDeps['claudeCommand']
  /** Finds `claude` for the health check and the default `claudeCommand`. Tests pass a fake so the real one never runs. */
  resolveClaude?: typeof defaultResolveClaude
  /**
   * Runs once the server listens, before any stored session is read (cli.ts claims server.json here, so a second
   * Sennit never touches the store). If it rejects, the server is closed and createSennit rejects with the same error.
   */
  beforeLoad?: (port: number) => Promise<void>
  /** What `POST /api/quit` does, after replying. Default: `shutdown()`. cli.ts passes its full shutdown and exit. */
  onQuit?: () => void
}

export type Sennit = { url: string; port: number; manager: SessionManager; shutdown(): Promise<void> }

function loadValidSettings(home: string, db: Db): Settings {
  const settings = loadSettings(db)
  try {
    return validateSettings(settings, { lenient: true })
  } catch (err) {
    throw new Error(`The settings stored in ${dbFile(home)} are not valid: ${(err as Error).message}`)
  }
}

/** Join the store, the session manager, the inbox, the event hub and the HTTP server into one running Sennit. */
export async function createSennit(opts: SennitOptions): Promise<Sennit> {
  const { home } = opts
  const resolve = opts.resolveClaude ?? defaultResolveClaude
  const fresh = !fs.existsSync(dbFile(home))
  const db = openStore(home)
  try {
    await ensureImported(db, home)
  } catch (err) {
    // The transaction has rolled back, so the old files are read again on the next start. Remove the database only if
    // this start created it, and never while another Sennit holds it (busy or locked); a failed removal is not the news.
    db.close()
    const code = (err as { errcode?: unknown }).errcode
    const busy = typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6)
    if (fresh && !busy) {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.rmSync(dbFile(home) + suffix, { force: true })
        } catch {
          // best effort
        }
      }
    }
    throw new Error(`Sennit could not import your existing data from ${home}: ${(err as Error).message}. Nothing was changed; your files are as they were.`)
  }
  let settings: Settings
  let projects: ProjectStore
  try {
    settings = loadValidSettings(home, db)
    projects = ProjectStore.load(db)
  } catch (err) {
    db.close()
    throw err
  }
  const inbox = new Inbox()
  // Replaced before the link is printed: nobody can connect before then without the token.
  let health: Health = { claude: { status: 'missing', message: 'Checking Claude Code.' }, account: null, store: { path: home, writable: true } }

  let runner: WorkflowRunner | undefined
  const hub = new SseHub(() => ({ projects: projects.list(), sessions: manager.list(), decisions: inbox.list(), settings, health, homeDir: os.homedir(), features: runner?.list() ?? [] }))
  // Every write of the settings row goes through this one queue and saves the settings as they are then.
  const writeSettings = settingsWriter(db, () => settings)
  const manager: SessionManager = new SessionManager({
    home,
    db,
    projects,
    settings: () => settings,
    saveSettings: writeSettings,
    saveCache: async (cache) => {
      settings.cache = cache
      await writeSettings()
      hub.broadcast({ type: 'settings', settings })
    },
    claudeCommand: opts.claudeCommand ?? (async () => {
      const found = await resolve(settings.claudePath)
      if ('error' in found) throw new Error(found.error)
      return { command: found.command, ...(found.prefixArgs ? { prefixArgs: found.prefixArgs } : {}) }
    }),
    inbox,
    broadcast: (e) => {
      hub.broadcast(e)
      runner?.observe(e)
    },
    workflowLaunch: (meta) => runner?.launchFor(meta),
  })

  let tick: NodeJS.Timeout | undefined
  let stopping: Promise<void> | undefined
  const shutdown = (): Promise<void> => {
    stopping ??= (async () => {
      clearInterval(tick)
      try {
        await runner?.shutdown()
      } finally {
        try {
          await manager.shutdown()
        } finally {
          try {
            await server.close() // also closes the event streams and every open connection
          } finally {
            db.close()
          }
        }
      }
    })()
    return stopping
  }

  const app: App = {
    manager,
    projects,
    inbox,
    hub,
    get workflow() {
      if (!runner) throw new Error('Workflow runner is not loaded yet.')
      return runner
    },
    getSettings: () => settings,
    // The route has validated the body already and broadcasts `settings` after this resolves.
    setSettings: async (s) => {
      const previous = settings
      const next = validateSettings(s)
      settings = next
      try {
        await writeSettings()
      } catch (err) {
        if (settings === next) settings = previous // not saved: keep what is on disk, unless changed again since
        throw err
      }
    },
    // The route broadcasts `health` after this resolves.
    refreshHealth: async () => {
      health = await computeHealth({ home, settings, resolve })
      return health
    },
    quit: () => {
      if (opts.onQuit) opts.onQuit()
      else void shutdown().catch((err: unknown) => console.error('Sennit could not shut down cleanly:', err))
    },
  }

  let server: Awaited<ReturnType<typeof startHttpServer>>
  try {
    server = await startHttpServer({ port: opts.port, token: opts.token, staticDir: opts.staticDir, devOrigin: opts.devOrigin, app })
  } catch (err) {
    db.close()
    throw err
  }
  try {
    await opts.beforeLoad?.(server.port)
    await manager.load()
    runner = await WorkflowRunner.load({
      home,
      db,
      projects,
      settings: () => settings,
      sessions: manager,
      broadcast: (e) => hub.broadcast(e),
    })
    health = await computeHealth({ home, settings, resolve })
    tick = setInterval(() => {
      manager.tick(Date.now()).catch((err: unknown) => console.warn(`Sennit could not put idle sessions to sleep: ${(err as Error).message}`))
    }, TICK_MS)
    tick.unref()
  } catch (err) {
    await shutdown().catch(() => {})
    throw err
  }

  return { url: `http://127.0.0.1:${server.port}/?t=${opts.token}`, port: server.port, manager, shutdown }
}
