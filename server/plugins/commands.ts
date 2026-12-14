// Runs the commands a plugin's manifest declares: without a shell, in the project folder, under a time limit and in a
// process tree Sennit can always kill (a Windows kill-on-close job, else killTree on the process or its group).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { createKillOnCloseJob } from '../claude/job-object.ts'
import type { KillOnCloseJob } from '../claude/job-object.ts'
import { killTree } from '../claude/kill-tree.ts'
import type { CommandResult } from '../../shared/plugins.ts'

const TIMEOUT_MS = 60_000
const OUTPUT_BYTES = 1_048_576
const PER_PLUGIN = 4
/** How long to wait for 'close' after the process exited or its tree was killed (a pipe a leftover may hold open). */
const CLOSE_GRACE_MS = 2000

/** Sennit's environment minus Claude Code's and Sennit's own keys (compared upper-cased on Windows). */
export function commandEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    const k = process.platform === 'win32' ? key.toUpperCase() : key
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('SENNIT_')) continue
    env[key] = value
  }
  return env
}

/** A command that could not run or finish; its message goes to the plugin as the call's error. */
export class CommandError extends Error {}

const SHELL_HINT = '; a .cmd or .bat program cannot run without a shell'

/** An environment value by name, the name compared upper-cased on Windows (where `Path` is PATH). */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== 'win32') return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

/** The file system calls resolveProgram makes; tests replace them (an app alias cannot be made in a test). */
export type ProgramFiles = {
  /** Whether something that is not a folder is at `p` (lstat: an app execution alias cannot be stat'ed). */
  isEntry(p: string): boolean
  /** Whether `p` may be run: on POSIX it has the execute bit for Sennit; on Windows always. */
  executable(p: string): boolean
  /** The real path of `p`; throws when it cannot be resolved (an app alias answers EACCES). */
  realpath(p: string): string
}

const systemFiles: ProgramFiles = {
  isEntry(p) {
    try {
      return !fs.lstatSync(p).isDirectory()
    } catch {
      return false
    }
  },
  executable(p) {
    if (process.platform === 'win32') return true
    try {
      fs.accessSync(p, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  realpath: (p) => fs.realpathSync.native(p),
}

/**
 * The absolute path of the program a bare name runs, found in Sennit itself on `env`'s PATH (and, on Windows, with
 * each PATHEXT extension) and never in the command's folder: Windows would otherwise look in the project first, where
 * a plugin can write a program of its own. Empty and relative PATH entries are skipped (they mean the current folder).
 * The answer is the path in the PATH folder, not a link's target, so a program that reads the name it was run under
 * (ccache, clang++, busybox) behaves as it would in a terminal. A program named by its path is answered as it is.
 * Throws CommandError when nothing is found, when it is a .cmd or .bat (it cannot run without a shell), or when its
 * real path is inside the project.
 */
export function resolveProgram(
  program: string,
  env: NodeJS.ProcessEnv,
  projectRoot: string,
  files: ProgramFiles = systemFiles,
): string {
  const win = process.platform === 'win32'
  if (program.includes('/') || (win && (program.includes('\\') || program.includes(':')))) return program
  const notFound = new CommandError(`program not found: ${program}${win ? SHELL_HINT : ''}`)
  const extensions = win
    ? [
        ...(path.extname(program) !== '' ? [''] : []),
        ...(envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== ''),
      ]
    : ['']
  // The real path when it resolves; else its folder's real path with the name (an app alias cannot be resolved).
  const realOr = (p: string): string => {
    try {
      return files.realpath(p)
    } catch {
      try {
        return path.join(files.realpath(path.dirname(p)), path.basename(p))
      } catch {
        return path.resolve(p)
      }
    }
  }
  const fold = (s: string) => (win ? s.toLowerCase() : s)
  for (const raw of (envValue(env, 'PATH') ?? '').split(path.delimiter)) {
    const dir = win ? raw.replace(/^"(.*)"$/, '$1') : raw
    if (dir === '' || !path.isAbsolute(dir)) continue
    for (const ext of extensions) {
      const candidate = path.join(dir, program + ext)
      if (!files.isEntry(candidate) || !files.executable(candidate)) continue
      if (win && /\.(cmd|bat)$/i.test(candidate)) throw notFound
      // Checked by its real path, so a link on PATH that leads into the project is caught; spawned by its own path.
      const relative = path.relative(fold(realOr(projectRoot)), fold(realOr(candidate)))
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        throw new CommandError(`${program} resolves inside the project; plugin commands run programs from the system PATH only`)
      }
      return candidate
    }
  }
  throw notFound
}

function startError(program: string, e: unknown): CommandError {
  const code = (e as NodeJS.ErrnoException | null)?.code
  // Node answers EINVAL on Windows for a .cmd or .bat with shell: false; a bare `npm` finds no npm.exe: ENOENT.
  if (code === 'ENOENT' || (process.platform === 'win32' && code === 'EINVAL')) {
    const hint = process.platform === 'win32' ? '; a .cmd or .bat program cannot run without a shell' : ''
    return new CommandError(`program not found: ${program}${hint}`)
  }
  return new CommandError(`could not start ${program}: ${(e as Error).message}`)
}

/** Keeps the first `limit` bytes of a stream and drops the rest, so a flood never grows Sennit's memory. */
class Kept {
  private chunks: Buffer[] = []
  private size = 0
  cut = false
  private readonly limit: number
  constructor(limit: number) {
    this.limit = limit
  }
  push(b: Buffer): void {
    const room = this.limit - this.size
    if (b.length > room) {
      this.cut = true
      if (room <= 0) return
      b = Buffer.from(b.subarray(0, room)) // a copy, so the rest of the chunk can be freed
    }
    this.chunks.push(b)
    this.size += b.length
  }
  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

type Run = { done: Promise<CommandResult>; stop(reason: string): void }

export class PluginCommands {
  private readonly timeoutMs: number
  private readonly outputBytes: number
  private readonly perPlugin: number
  private readonly createJob: () => KillOnCloseJob | null
  private readonly killTree: typeof killTree
  private readonly closeGraceMs: number
  private readonly spawn: typeof spawn
  private readonly runs = new Map<string, Set<Run>>()

  constructor(o: {
    timeoutMs?: number
    outputBytes?: number
    perPlugin?: number
    createJob?: () => KillOnCloseJob | null
    killTree?: typeof killTree
    /** How long to wait for 'close' after the exit or the kill before settling anyway (default 2000). */
    closeGraceMs?: number
    /** Test seam: starts the process (default `child_process.spawn`). */
    spawn?: typeof spawn
  } = {}) {
    this.closeGraceMs = o.closeGraceMs ?? CLOSE_GRACE_MS
    this.spawn = o.spawn ?? spawn
    this.timeoutMs = o.timeoutMs ?? TIMEOUT_MS
    this.outputBytes = o.outputBytes ?? OUTPUT_BYTES
    this.perPlugin = o.perPlugin ?? PER_PLUGIN
    this.createJob = o.createJob ?? createKillOnCloseJob
    this.killTree = o.killTree ?? killTree
  }

  /** How many of the plugin's commands are running (a stopped one counts until it has settled). */
  running(pluginId: string): number {
    return this.runs.get(pluginId)?.size ?? 0
  }

  /**
   * Runs `argv` in `cwd` and resolves with its exit code and output. Rejects with CommandError when the plugin already
   * has `perPlugin` running, the program cannot start, the time limit passes, or the run is stopped (`signal` or
   * `stopFor`); a stopped or timed-out run settles only once its process tree has been killed.
   */
  run(pluginId: string, argv: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult> {
    if (signal?.aborted) return Promise.reject(new CommandError('stopped'))
    if (argv.length === 0) return Promise.reject(new CommandError('no program given'))
    if (this.running(pluginId) >= this.perPlugin) {
      return Promise.reject(new CommandError(`too many commands running (${this.perPlugin} at most)`))
    }
    // Found here, on PATH only: Windows would otherwise look in the project folder first, where a plugin can write.
    try {
      argv = [resolveProgram(argv[0], process.env, cwd), ...argv.slice(1)]
    } catch (e) {
      return Promise.reject(e)
    }
    let set = this.runs.get(pluginId)
    if (!set) this.runs.set(pluginId, (set = new Set()))
    const mine = set
    let run: Run | undefined // undefined while start() runs: a program that cannot start settles inside it
    const onAbort = () => run?.stop('stopped')
    const forget = () => {
      if (run) mine.delete(run)
      if (mine.size === 0 && this.runs.get(pluginId) === mine) this.runs.delete(pluginId)
    }
    let settledEarly = false
    run = this.start(argv, cwd, () => {
      signal?.removeEventListener('abort', onAbort)
      if (run) forget()
      else settledEarly = true
    })
    if (settledEarly) forget()
    else {
      mine.add(run)
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    return run.done
  }

  /** Stops every run of the plugin and resolves once each has settled. */
  async stopFor(pluginId: string): Promise<void> {
    const runs = [...(this.runs.get(pluginId) ?? [])]
    for (const r of runs) r.stop('stopped')
    await Promise.allSettled(runs.map((r) => r.done))
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runs.keys()].map((id) => this.stopFor(id)))
  }

  private start(argv: string[], cwd: string, onSettle: () => void): Run {
    let resolve!: (r: CommandResult) => void
    let reject!: (e: CommandError) => void
    const done = new Promise<CommandResult>((res, rej) => { resolve = res; reject = rej })
    const out = new Kept(this.outputBytes)
    const err = new Kept(this.outputBytes)
    let child: ChildProcess | undefined
    let job: KillOnCloseJob | null = null
    let settled = false
    let stopReason: string | undefined
    let killed = false
    let closed = false
    let exitCode: number | null = null
    let exited = false
    let timer: NodeJS.Timeout | undefined
    let graceTimer: NodeJS.Timeout | undefined

    const settle = (outcome: { result: CommandResult } | { error: CommandError }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(graceTimer)
      child?.stdout?.destroy()
      child?.stderr?.destroy()
      job?.close() // a no-op when already closed; ends anything left in it
      onSettle()
      if ('result' in outcome) resolve(outcome.result)
      else reject(outcome.error)
    }
    // A stopped run is done once both its kill has finished and the child has closed (as the setup runner does).
    const onClosed = () => {
      if (closed) return
      closed = true
      if (stopReason === undefined) {
        settle({ result: { exitCode, stdout: out.text(), stderr: err.text(), truncated: out.cut || err.cut } })
      } else if (killed) settle({ error: new CommandError(stopReason) })
    }
    // A leftover that holds a pipe open would keep 'close' from ever coming: give up on it after a grace.
    const awaitClose = () => {
      if (graceTimer === undefined) graceTimer = setTimeout(onClosed, this.closeGraceMs).unref()
    }
    const stop = (reason: string) => {
      // Once the command has exited its result stands; only the wait for 'close' (or its grace) is left.
      if (settled || stopReason !== undefined || exited) return
      stopReason = reason
      clearTimeout(timer)
      const pid = child?.pid
      if (pid === undefined) return // never started: its 'error' settles it
      const afterKill = () => {
        killed = true
        if (closed) settle({ error: new CommandError(reason) })
        else awaitClose()
      }
      if (job) {
        job.close() // kills the whole tree
        afterKill()
      } else void this.killTree(pid).then(afterKill, afterKill)
    }

    try {
      child = this.spawn(argv[0], argv.slice(1), {
        shell: false,
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: commandEnv(process.env),
      })
    } catch (e) {
      settle({ error: startError(argv[0], e) })
      return { done, stop }
    }
    const pid = child.pid
    // First, before anything that could throw: a failed spawn (pid undefined) reports itself only through 'error', and
    // an 'error' with no listener would crash Sennit. After a successful spawn, 'error' means a kill or send failed; the
    // run still settles by its exit or its stop, so there is nothing to do.
    child.on('error', (e) => {
      if (pid === undefined) settle({ error: startError(argv[0], e) })
    })
    if (pid !== undefined) {
      job = this.createJob()
      if (job && !job.assign(pid)) {
        // Not in the job, so closing it would kill nothing: use killTree instead.
        job.close()
        job = null
      }
    }
    // A spawn that failed with EMFILE or ENFILE has no stdio streams.
    child.stdout?.on('data', (b: Buffer) => out.push(b))
    child.stderr?.on('data', (b: Buffer) => err.push(b))
    child.on('exit', (code) => {
      exited = true
      clearTimeout(timer) // the time limit is for the command, not for a leftover holding its pipes
      exitCode = code
      if (stopReason === undefined) {
        // The command is done; whatever it left behind goes too. Windows: close the job. Elsewhere the group outlives its leader.
        if (job) job.close()
        else if (process.platform !== 'win32') void this.killTree(pid!).catch(() => {})
      }
      awaitClose()
    })
    child.on('close', onClosed)
    timer = setTimeout(() => stop(`timed out after ${Math.max(1, Math.round(this.timeoutMs / 1000))} s`), this.timeoutMs)
    return { done, stop }
  }
}
