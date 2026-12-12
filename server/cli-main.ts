// Everything the `sennit` command does; cli.ts is the entry and loads this once the Node.js version is checked.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSennit } from './app.ts'
import type { Sennit } from './app.ts'
import { dbFile, openDb } from './db/db.ts'
import { formatImportSummary, importLegacy } from './db/import-legacy.ts'
import { migrate } from './db/migrations.ts'
import { claimInstance, releaseInstance } from './instance.ts'
import type { InstanceInfo } from './instance.ts'
import { openBrowser } from './open-browser.ts'
import { sennitHome } from './paths.ts'

const DEFAULT_PORT = 7373
/** A second Ctrl+C within this long of the first stops Sennit even with sessions working. */
const CONFIRM_MS = 10_000
const PROBE_TIMEOUT_MS = 1_500

export type CliArgs = { port: number; open: boolean; devOrigin?: string; command?: { kind: 'import-check'; home?: string } }

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { port: DEFAULT_PORT, open: true }
  if (argv[0] === 'import-check') {
    const rest = argv.slice(1)
    if (rest.length > 1 || rest[0]?.startsWith('-')) throw new Error('import-check takes only an optional folder.')
    args.command = rest[0] === undefined ? { kind: 'import-check' } : { kind: 'import-check', home: rest[0] }
    return args
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--no-open') {
      args.open = false
    } else if (arg === '--port') {
      const value = argv[++i]
      const port = Number(value)
      if (!value || !/^\d+$/.test(value) || port > 65535) throw new Error('--port needs a number from 0 to 65535.')
      args.port = port
    } else if (arg === '--dev-origin') {
      let origin: string | undefined
      try {
        origin = new URL(argv[++i] ?? '').origin
      } catch {
        // not a URL
      }
      if (!origin || origin === 'null') throw new Error('--dev-origin needs a URL, like http://localhost:5173.')
      args.devOrigin = origin
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return args
}

/**
 * Dry run of the first-start import: imports `home` into a throwaway database under the temp folder and logs what
 * came across. Writes nothing under `home`. Returns the exit code (0 fine, 1 no such folder or the import would stop).
 * `tmpParent` is where the throwaway folder goes (the temp folder by default).
 */
export async function importCheck(home: string, log: (line: string) => void = console.log, tmpParent: string = os.tmpdir()): Promise<number> {
  if (!fs.statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    log(`No Sennit data found at ${home}.`)
    return 1
  }
  const tmp = fs.mkdtempSync(path.join(tmpParent, 'sennit-import-check-'))
  let db: ReturnType<typeof openDb> | undefined
  try {
    const file = dbFile(tmp)
    db = openDb(file)
    // Nothing else opens this database: no waiting on a lock another process holds (the driver would busy-wait the event
    // loop), and no -wal/-shm files for the temp folder's scanners to hold.
    db.exec('PRAGMA busy_timeout = 0')
    db.exec('PRAGMA journal_mode = DELETE')
    migrate(db, file)
    log(formatImportSummary(await importLegacy(db, home), home, { dryRun: true }))
    return 0
  } catch (err) {
    log(`The import would stop: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  } finally {
    try {
      db?.close()
    } catch {
      // closing a broken handle must not hide the result
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

const pageUrl = (port: number, token: string) => `http://127.0.0.1:${port}/?t=${token}`

/** The built UI next to the compiled cli.js (dist/server/cli.js → dist/web), or null when running from source. */
function staticDir(): string | null {
  if (import.meta.filename.endsWith('.ts')) return null
  const dir = path.resolve(import.meta.dirname, '..', 'web')
  return fs.existsSync(path.join(dir, 'index.html')) ? dir : null
}

/** Whether something answers HTTP on the port a live pid's server.json names (pids get reused, especially on Windows). */
async function answers(existing: InstanceInfo): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${existing.port}/`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'manual' })
    await res.body?.cancel()
    return true
  } catch {
    return false
  }
}

/** Thrown from beforeLoad when server.json names another live Sennit. */
class AlreadyRunning extends Error {
  readonly existing: InstanceInfo
  constructor(existing: InstanceInfo) {
    super('Sennit is already running.')
    this.existing = existing
  }
}

/**
 * What a stop signal does. SIGINT with sessions working only warns, unless it repeats within 10 s. Any stop signal
 * while Sennit is already stopping forces the exit (`force`: release server.json, exit 1), so a hung shutdown can
 * always be quit.
 */
export function signalHandler(deps: {
  isStopping(): boolean
  workingCount(): number
  stop(): void
  force(): void
  log(message: string): void
  now?(): number
}): (signal: NodeJS.Signals) => void {
  let lastSigint = -Infinity
  return (signal) => {
    if (deps.isStopping()) {
      deps.log('Sennit is still stopping; quitting now.')
      deps.force()
      return
    }
    if (signal === 'SIGINT') {
      const now = deps.now?.() ?? Date.now()
      const recent = now - lastSigint < CONFIRM_MS
      lastSigint = now
      const working = deps.workingCount()
      if (working > 0 && !recent) {
        deps.log(`${working} sessions are working; press Ctrl+C again to stop them.`)
        return
      }
    }
    deps.stop()
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv)
  if (args.command) {
    // Not process.exit(): on a Windows terminal it can cut the summary off before it is all written.
    process.exitCode = await importCheck(args.command.home ?? sennitHome())
    return
  }
  const home = sennitHome()
  const token = randomBytes(24).toString('base64url')

  let sennit: Sennit | undefined
  let stopping: Promise<void> | undefined
  /** The full shutdown, run once whatever asks for it: stop every session, close the server, remove server.json, exit 0. */
  function stop(): Promise<void> {
    stopping ??= (async () => {
      console.log('Sennit is stopping.')
      try {
        await sennit?.shutdown()
      } catch (err) {
        console.error(`Sennit could not shut down cleanly: ${(err as Error).message}`)
      }
      await releaseInstance(home).catch(() => {})
      process.exit(0)
    })()
    return stopping
  }

  try {
    sennit = await createSennit({
      home,
      port: args.port,
      token,
      staticDir: staticDir(),
      devOrigin: args.devOrigin,
      beforeLoad: async (port) => {
        const claim = await claimInstance(home, { pid: process.pid, port, token }, { isAlive: answers })
        if (!claim.claimed) throw new AlreadyRunning(claim.existing)
      },
      onQuit: () => void stop(),
    })
  } catch (err) {
    if (!(err instanceof AlreadyRunning)) {
      await releaseInstance(home).catch(() => {}) // the startup error is the one worth reporting
      throw err
    }
    const url = pageUrl(err.existing.port, err.existing.token)
    console.log(`Sennit is already running at ${url}`)
    if (args.open) openBrowser(url)
    process.exit(0)
  }
  const { manager, url } = sennit

  const onSignal = signalHandler({
    isStopping: () => stopping !== undefined,
    workingCount: () => manager.workingCount(),
    stop: () => void stop(),
    force: () => void releaseInstance(home).catch(() => {}).finally(() => process.exit(1)),
    log: (m) => console.log(m),
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])] as NodeJS.Signals[]) {
    process.on(signal, () => onSignal(signal))
  }

  console.log(`Sennit is running at ${url}`)
  if (args.open) openBrowser(url)
}

/** Run the `sennit` command. cli.ts calls this once it has checked the Node.js version. */
export async function run(): Promise<void> {
  try {
    await main()
  } catch (err) {
    console.error(`Sennit could not start: ${err instanceof Error ? err.message : String(err)}`)
    if (process.env.SENNIT_DEBUG && err instanceof Error && err.stack) console.error(err.stack)
    process.exit(1)
  }
}
