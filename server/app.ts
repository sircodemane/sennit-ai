import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Health, Settings } from '../shared/types.ts'
import { resolveClaude as defaultResolveClaude } from './claude/binary.ts'
import { fetchClaudeInfo } from './claude/claude-info.ts'
import { computeHealth } from './health.ts'
import { canonicalPath, claudeInfoDir, PRIVATE_DIR } from './paths.ts'
import type { App } from './http/routes.ts'
import { defaultFolderPicker } from './pick-folder.ts'
import { startHttpServer } from './http/server.ts'
import { SseHub } from './http/sse.ts'
import { Inbox } from './sessions/inbox.ts'
import { SessionManager } from './sessions/manager.ts'
import type { ClaudeCommand } from './sessions/manager.ts'
import { dbFile } from './db/db.ts'
import { ensureImported } from './db/import-legacy.ts'
import type { Db } from './db/db.ts'
import { openStore } from './db/migrations.ts'
import { PluginAbilities } from './plugins/abilities.ts'
import { PluginCommands } from './plugins/commands.ts'
import { OpenPlugins } from './plugins/pages.ts'
import { PluginAsks } from './plugins/asks.ts'
import { PluginStore } from './plugins/store.ts'
import { pluginTools } from './plugins/tools.ts'
import { pluginWatchers } from './plugins/watch.ts'
import { pluginsDir, readWork, workDir } from './plugins/work.ts'
import { ProjectStore } from './store/projects.ts'
import type { SessionMeta } from './store/session-log.ts'
import { WorkflowRunner } from './workflow/runner.ts'
import { loadSettings, settingsWriter, validateSettings } from './store/settings.ts'

const TICK_MS = 60_000

export type SennitOptions = {
  home: string
  port: number
  token: string
  staticDir: string | null
  devOrigin?: string
  /**
   * How to run `claude`: for the session `meta` describes, or with no meta for the read of Claude's models and account.
   * Default: what `resolveClaude(settings.claudePath)` finds, or its error text as the error.
   */
  claudeCommand?: (meta?: SessionMeta) => Promise<ClaudeCommand>
  /** Finds `claude` for the health check and the default `claudeCommand`. Tests pass a fake so the real one never runs. */
  resolveClaude?: typeof defaultResolveClaude
  /**
   * Runs once the server listens, before the database is opened (cli.ts claims server.json here, so a second Sennit
   * never opens, imports into or reads the store). If it rejects, the server is closed and createSennit rejects with
   * the same error.
   */
  beforeLoad?: (port: number) => Promise<void>
  /** What `POST /api/quit` does, after replying. Default: `shutdown()`. cli.ts passes its full shutdown and exit. */
  onQuit?: () => void
  /** Where the summary of the one-time import of the old files goes. Default: console.log. */
  log?: (line: string) => void
  /**
   * Read Claude's models, account and version without a session (at start-up, on Re-check, when the Claude path
   * changes). Default true. Tests whose `claudeCommand` hands out one scenario per session pass false.
   */
  readClaudeInfo?: boolean
  /** How long a feature's messages wait for more before its assessor starts. Default: the runner's ASSESS_QUIET_MS. Tests pass 0. */
  assessQuietMs?: number
  /** Runs plugins' commands. Default: a new PluginCommands. Tests pass a stand-in to see what is stopped. */
  pluginCommands?: PluginCommands
}

export type Sennit = { url: string; port: number; manager: SessionManager; runner: WorkflowRunner; shutdown(): Promise<void> }

function loadValidSettings(home: string, db: Db): Settings {
  const settings = loadSettings(db)
  try {
    return validateSettings(settings, { lenient: true })
  } catch (err) {
    throw new Error(`The settings stored in ${dbFile(home)} are not valid: ${(err as Error).message}`)
  }
}

/**
 * Remove the database a failed import leaves behind, but only if this start created it, and never while another
 * Sennit holds it (busy or locked). Best effort: a failed removal is not the news.
 */
function removeFailedImport(home: string, created: boolean, err: unknown): void {
  const code = (err as { errcode?: unknown }).errcode
  const busy = typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6)
  if (!created || busy) return
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbFile(home) + suffix, { force: true })
    } catch {
      // best effort
    }
  }
}

/** Join the store, the session manager, the inbox, the event hub and the HTTP server into one running Sennit. */
export async function createSennit(opts: SennitOptions): Promise<Sennit> {
  const typedHome = opts.home
  let home = typedHome // resolved once the folder exists, before anything derives a path from it
  const resolve = opts.resolveClaude ?? defaultResolveClaude
  const inbox = new Inbox()
  // Replaced before the link is printed: nobody can connect before then without the token.
  let health: Health = { claude: { status: 'missing', message: 'Checking Claude Code.' }, account: null, store: { path: home, writable: true } }

  // The database and everything read from it load only once beforeLoad has passed, so a refused launch (another
  // Sennit is running) never opens it. The server listens before then, since beforeLoad needs its port, but no request
  // can reach these early: the link with the token is printed only after createSennit returns.
  let db: Db | undefined
  let settings: Settings | undefined
  let projects: ProjectStore | undefined
  let manager: SessionManager | undefined
  let runner: WorkflowRunner | undefined
  let pluginStore: PluginStore | undefined
  let pluginAbilities: PluginAbilities | undefined
  let writeSettings: (() => Promise<void>) | undefined
  const loaded = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`${what} not loaded yet.`)
    return value
  }
  const currentSettings = (): Settings => loaded(settings, 'Settings are')
  const claudeCommand: (meta?: SessionMeta) => Promise<ClaudeCommand> = opts.claudeCommand ?? (async () => {
    const found = await resolve(currentSettings().claudePath)
    if ('error' in found) throw new Error(found.error)
    return { command: found.command, ...(found.prefixArgs ? { prefixArgs: found.prefixArgs } : {}) }
  })

  // A plugin's commands run only while some page has it open: the last page to leave it ends them.
  const pluginCommands = opts.pluginCommands ?? new PluginCommands()
  const openPlugins = new OpenPlugins({
    onLastClosed: (pluginId) => {
      pluginCommands.stopFor(pluginId).catch((err: unknown) => console.error(`Sennit could not stop the commands of plugin ${pluginId}:`, err))
    },
  })
  const hub = new SseHub(() => ({
    projects: loaded(projects, 'Projects are').list(),
    sessions: loaded(manager, 'Sessions are').list(),
    decisions: inbox.list(),
    settings: currentSettings(),
    health,
    homeDir: os.homedir(),
    features: runner?.list() ?? [],
    plugins: pluginStore?.list() ?? [],
    pluginAsks: pluginAsks.list(),
    drafts: loaded(manager, 'Sessions are').drafts(),
  }), undefined, (pageId) => openPlugins.dropPage(pageId))
  const pluginAsks = new PluginAsks((e) => hub.broadcast(e))
  const pluginWork = pluginWatchers({ home: () => home, broadcast: (e) => hub.broadcast(e) })

  // What Claude reports about itself (CLI version, models, account), from a session's start-up or from readClaudeInfo.
  const saveCache = async (cache: Settings['cache']): Promise<void> => {
    const save = loaded(writeSettings, 'Settings are')
    const current = currentSettings()
    current.cache = cache
    await save()
    health = { ...health, account: cache.account }
    hub.broadcast({ type: 'settings', settings: current })
    hub.broadcast({ type: 'health', health })
  }

  // Read the cache's contents from Claude without a session, in the background: at start-up, on Re-check, and when the
  // Claude path changes. It goes around the session manager, so it never shows as a session. A call while one runs
  // runs once more after it. A failure keeps the cache as it was: the health check already reports a missing or old
  // Claude, so it only goes to the console.
  const infoAbort = new AbortController()
  let infoRun: Promise<void> | undefined
  let infoAgain = false
  const readInfoOnce = async (): Promise<void> => {
    try {
      const cmd = await claudeCommand()
      const cwd = claudeInfoDir(home)
      await fs.promises.mkdir(cwd, { recursive: true, mode: PRIVATE_DIR })
      const info = await fetchClaudeInfo({ command: cmd.command, prefixArgs: cmd.prefixArgs, cwd, baseEnv: { ...process.env, ...cmd.env } }, { signal: infoAbort.signal })
      if (infoAbort.signal.aborted) return
      await saveCache(info)
    } catch (err) {
      if (!infoAbort.signal.aborted) console.warn(`Sennit could not read the models and account from Claude Code: ${(err as Error).message}`)
    }
  }
  const readClaudeInfo = (): void => {
    if (opts.readClaudeInfo === false || infoAbort.signal.aborted) return
    if (infoRun) {
      infoAgain = true
      return
    }
    infoRun = (async () => {
      do {
        infoAgain = false
        await readInfoOnce()
      } while (infoAgain && !infoAbort.signal.aborted)
    })().finally(() => { infoRun = undefined })
  }

  const pickFolder = defaultFolderPicker()
  let server: Awaited<ReturnType<typeof startHttpServer>>
  let tick: NodeJS.Timeout | undefined
  let stopping: Promise<void> | undefined
  const shutdown = (): Promise<void> => {
    stopping ??= (async () => {
      clearInterval(tick)
      pickFolder.close() // an open folder dialog would outlive Sennit
      infoAbort.abort()
      await infoRun // never rejects; Claude is gone once it settles
      try {
        pluginWork.stopAll()
        await runner?.shutdown()
      } finally {
        try {
          await manager?.shutdown()
        } finally {
          try {
            await server.close() // also closes the event streams and every open connection
          } finally {
            try {
              await pluginCommands.stopAll() // no call can start one now that the server is closed
            } finally {
              db?.close()
            }
          }
        }
      }
    })()
    return stopping
  }

  const app: App = {
    get manager() {
      return loaded(manager, 'Sessions are')
    },
    get projects() {
      return loaded(projects, 'Projects are')
    },
    inbox,
    hub,
    get workflow() {
      return loaded(runner, 'Workflow runner is')
    },
    get plugins() {
      return loaded(pluginStore, 'Plugins are')
    },
    get pluginAbilities() {
      return loaded(pluginAbilities, 'Plugins are')
    },
    pluginAsks,
    openPlugins,
    pluginWork,
    home: () => home,
    pickFolder,
    getSettings: currentSettings,
    // The route has validated the body already and broadcasts `settings` after this resolves. The cache is
    // Sennit's own (CLI version, models, account): the copy a caller sends may be older, so it is kept as is.
    setSettings: async (s) => {
      const save = loaded(writeSettings, 'Settings are')
      const previous = currentSettings()
      const next = { ...validateSettings(s), cache: previous.cache }
      settings = next
      try {
        await save()
      } catch (err) {
        if (settings === next) settings = previous // not saved: keep what is on disk, unless changed again since
        throw err
      }
      if (next.claudePath !== previous.claudePath) readClaudeInfo()
    },
    // The route broadcasts `health` after this resolves. Re-check reads Claude's details again too: a new CLI version
    // or account shows there.
    refreshHealth: async () => {
      health = await computeHealth({ home, settings: currentSettings(), resolve })
      readClaudeInfo()
      return health
    },
    quit: () => {
      if (opts.onQuit) opts.onQuit()
      else void shutdown().catch((err: unknown) => console.error('Sennit could not shut down cleanly:', err))
    },
  }

  server = await startHttpServer({ port: opts.port, token: opts.token, staticDir: opts.staticDir, devOrigin: opts.devOrigin, app })
  try {
    await opts.beforeLoad?.(server.port)

    // The folder must exist to be resolved; from here every path derived from it (clones, snapshots, the leak check) is real.
    fs.mkdirSync(home, { recursive: true, mode: PRIVATE_DIR })
    home = await canonicalPath(home)
    const created = !fs.existsSync(dbFile(home))
    const store = openStore(home)
    db = store
    try {
      await ensureImported(store, home, opts.log)
    } catch (err) {
      // The transaction has rolled back, so the old files are read again on the next start.
      db = undefined
      store.close()
      removeFailedImport(home, created, err)
      throw new Error(`Sennit could not import your existing data from ${home}: ${(err as Error).message}. Nothing was changed; your files are as they were.`)
    }
    settings = loadValidSettings(home, store)
    const projectStore = ProjectStore.load(store)
    projects = projectStore
    // Every write of the settings row goes through this one queue and saves the settings as they are then.
    const save = settingsWriter(store, currentSettings)
    writeSettings = save
    const plugins = new PluginStore(store)
    pluginStore = plugins
    const broadcastPlugins = (): void => hub.broadcast({ type: 'plugins', plugins: plugins.list() })
    pluginAbilities = new PluginAbilities({
      store: plugins,
      asks: pluginAsks,
      projectPath: (id) => projectStore.get(id)?.path,
      workManifest: async (id) => {
        const read = await readWork(workDir(home, id))
        return read.ok ? read.manifest : undefined
      },
      onPluginsChanged: broadcastPlugins,
      commands: pluginCommands,
    })
    const sessions: SessionManager = new SessionManager({
      home,
      db: store,
      projects: projectStore,
      settings: currentSettings,
      saveSettings: save,
      // A real session's list wins until the next read: a project's or the person's settings can change the models.
      saveCache,
      claudeCommand,
      inbox,
      broadcast: (e) => {
        hub.broadcast(e)
        runner?.observe(e)
        if (e.type === 'session.removed') {
          // A deleted session no longer holds any plugin's work folder.
          const held = plugins.list().filter((p) => p.work?.holderSessionId === e.sessionId)
          for (const p of held) plugins.releaseWork(p.id)
          if (held.length > 0) broadcastPlugins()
        }
      },
      workflowLaunch: (meta) => runner?.launchFor(meta),
      // Plain sessions host the plugin tools. They are allowed without asking: the person asked for a plugin by
      // chatting, and the tools only touch Sennit's own plugin folders and database.
      plainLaunch: (meta) => {
        const tools = pluginTools({ home, store: plugins, sessionId: meta.id, onChange: broadcastPlugins })
        return { tools, addDirs: [pluginsDir(home)], allowedTools: tools.tools().map((t) => `mcp__sennit__${t.name}`) }
      },
    })
    manager = sessions
    await sessions.load()
    runner = await WorkflowRunner.load({
      home,
      typedHome: path.resolve(typedHome),
      db: store,
      projects: projectStore,
      settings: currentSettings,
      sessions,
      broadcast: (e) => hub.broadcast(e),
      ...(opts.assessQuietMs !== undefined ? { assessQuietMs: opts.assessQuietMs } : {}),
    })
    health = await computeHealth({ home, settings: currentSettings(), resolve })
    readClaudeInfo() // not awaited: Sennit starts with what is cached
    tick = setInterval(() => {
      sessions.tick(Date.now()).catch((err: unknown) => console.warn(`Sennit could not put idle sessions to sleep: ${(err as Error).message}`))
    }, TICK_MS)
    tick.unref()
    return { url: `http://127.0.0.1:${server.port}/?t=${opts.token}`, port: server.port, manager: sessions, runner, shutdown }
  } catch (err) {
    await shutdown().catch(() => {})
    throw err
  }
}
