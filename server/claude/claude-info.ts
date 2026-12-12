import type { AccountInfo, ModelInfo } from '../../shared/types.ts'
import {
  createLineBuffer, DEFAULT_STARTUP_TIMEOUT_MS, exitedMessage, parseAccount, parseModels, spawnClaude,
} from './connection.ts'
import type { KillOnCloseJob } from './job-object.ts'
import { killTree } from './kill-tree.ts'
import { sanitizeText } from './sanitize.ts'
import { compareVersions, MIN_CLI_VERSION, parseVersionOutput } from './version.ts'

/** What Claude reports about itself in its `initialize` reply: the same fields a session's start-up saves to the cache. */
export type ClaudeInfo = { cliVersion: string; account: AccountInfo | null; models: ModelInfo[] }

/**
 * Claude as `fetchClaudeInfo` starts it: keep no session (`--no-session-persistence`), load only the local settings of
 * an empty folder (so none of the person's plugins or hooks run), and start no MCP server. Not `--bare`: it skips the
 * login, and the reply would carry no account.
 */
export const CLAUDE_INFO_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--setting-sources', 'local', '--strict-mcp-config',
]

const STDERR_TAIL_CHARS = 2048
const DEFAULT_EXIT_GRACE_MS = 2000
const REQUEST_ID = 'sennit-info'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Start Claude in `cwd` (an empty folder), send a plain `initialize` and close its input, and read the version, account
 * and models from the reply. No message is sent, so no model turn runs. Rejects if Claude exits first, is too old,
 * refuses the request, does not answer within `timeoutMs`, or `signal` aborts. Either way, Claude and anything it
 * started are gone when this settles: it is given `exitGraceMs` to exit by itself, then its process tree is killed.
 */
export async function fetchClaudeInfo(
  launch: { command: string; prefixArgs?: string[]; cwd: string; baseEnv?: NodeJS.ProcessEnv },
  opts: { timeoutMs?: number; exitGraceMs?: number; createJob?: () => KillOnCloseJob | null; signal?: AbortSignal; startupTimer?: (fire: () => void, ms: number) => NodeJS.Timeout | undefined } = {},
): Promise<ClaudeInfo> {
  const grace = opts.exitGraceMs ?? DEFAULT_EXIT_GRACE_MS
  const { child, pid, job } = spawnClaude({ ...launch, args: CLAUDE_INFO_ARGS }, opts.createJob)
  let stderr = ''
  let code: number | null = null
  // Settles once Claude has gone (its exit plus its streams ending, which a grandchild can delay; `grace` bounds that wait): on 'close', a grace after 'exit' (a grandchild may hold the streams open), or a failed spawn.
  const ended = new Promise<void>((resolve) => {
    child.on('close', (c) => { code = c; resolve() })
    child.on('exit', (c) => { code = c; setTimeout(resolve, grace).unref() })
    child.on('error', (err) => {
      if (child.pid !== undefined) return
      stderr += `${err.message}\n`
      resolve()
    })
  })
  child.stdin.on('error', () => {})
  child.stdout.on('error', () => {})
  child.stderr.on('error', () => {})
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4 * STDERR_TAIL_CHARS) })

  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    const reply = await new Promise<Obj>((resolve, reject) => {
      const lines = createLineBuffer((line) => {
        let frame: unknown
        try {
          frame = JSON.parse(line)
        } catch {
          return
        }
        if (isObj(frame) && frame.type === 'control_response' && isObj(frame.response) && frame.response.request_id === REQUEST_ID) resolve(frame.response)
      })
      child.stdout.on('data', (chunk: string) => lines.push(chunk))
      const ms = opts.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
      const fire = () => reject(new Error(`Claude did not answer within ${ms / 1000} s`))
      timer = opts.startupTimer ? opts.startupTimer(fire, ms) : setTimeout(fire, ms) // startupTimer: a test seam, so a test fires the give-up when it chooses
      onAbort = () => reject(new Error("Sennit stopped reading Claude's details"))
      if (opts.signal?.aborted) return onAbort()
      opts.signal?.addEventListener('abort', onAbort)
      // Settled already if the reply came first.
      void ended.then(() => {
        lines.end()
        reject(new Error(exitedMessage({ code, stderrTail: sanitizeText(stderr).slice(-STDERR_TAIL_CHARS) })))
      })
      if (child.stdin.writable) {
        // A plain initialize: no gate hooks and no Sennit tools, since no tool will run.
        child.stdin.write(JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } }) + '\n')
        child.stdin.end()
      }
    })
    if (reply.subtype === 'error') throw new Error(`Claude refused the initialize request: ${sanitizeText(typeof reply.error === 'string' ? reply.error : 'initialize failed')}`)
    const r: Obj = isObj(reply.response) ? reply.response : {}
    const version = typeof r.claude_code_version === 'string' ? parseVersionOutput(r.claude_code_version) : null
    if (!version || compareVersions(version, MIN_CLI_VERSION) < 0) {
      throw new Error(`Claude Code ${version ?? '(unknown version)'} is too old for Sennit, which needs ${MIN_CLI_VERSION} or newer.`)
    }
    return { cliVersion: version, account: parseAccount(r.account), models: parseModels(r.models) }
  } finally {
    clearTimeout(timer)
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort)
    // Its input is closed, so Claude exits by itself; if it has not within the grace (or Sennit is stopping), kill it.
    let wait: NodeJS.Timeout | undefined
    const gone = opts.signal?.aborted ? false : await Promise.race([
      ended.then(() => true),
      new Promise<boolean>((resolve) => { wait = setTimeout(() => resolve(false), grace) }),
    ])
    clearTimeout(wait)
    // Closing the job also kills whatever Claude left behind. Elsewhere the process group outlives its leader.
    if (job) job.close()
    else if (!gone || process.platform !== 'win32') await killTree(pid).catch(() => {})
    // Killed (or already gone), so `ended` settles: 'close' once it and its streams are done, or a failed spawn. Return only then.
    await ended
  }
}
