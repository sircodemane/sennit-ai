import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  AccountInfo, Decision, DecisionAnswer, DecisionOutcome, DecisionKind, Draft, GateRule, GateVerdict, ModelInfo, NormalizedEvent, PermissionMode, SendMode, TaskOutput,
} from '../../shared/types.ts'
import { createKillOnCloseJob } from './job-object.ts'
import type { KillOnCloseJob } from './job-object.ts'
import { killTree } from './kill-tree.ts'
import { sanitizeText, stripAnsi } from './sanitize.ts'
import { DraftTracker } from './draft.ts'
import { translateFrame } from './translate.ts'
import { compareVersions, MIN_CLI_VERSION, parseVersionOutput } from './version.ts'

export type ClaudeLaunch = {
  command: string; prefixArgs?: string[]; cwd: string; model: string; effort?: string
  permissionMode: PermissionMode; resumeId?: string; baseEnv?: NodeJS.ProcessEnv
  /** Ask Claude Code for readable thinking (its showThinkingSummaries setting); without it thinking arrives empty. */
  thinkingSummaries?: boolean
  /** Ask for a `prompt_suggestion` frame after a turn (FINDINGS #23). */
  promptSuggestions?: boolean
  /** A role brief, appended to Claude's system prompt (`--append-system-prompt-file`). */
  briefFile?: string
  /** Tools allowed without asking (`--allowedTools`); omitted when empty. */
  allowedTools?: string[]
  /** Extra folders Claude may work in (`--add-dir`, one per entry). */
  addDirs?: string[]
}
export type GateFn = (call: { toolName: string; toolInput: unknown; toolUseId: string; agentId?: string }) => GateVerdict
export type ConnectionInfo = { claudeSessionId: string; cliVersion: string; account: AccountInfo | null; models: ModelInfo[] }

/** A tool Sennit hosts for Claude over the control channel (MCP server `sennit`; Claude sees it as `mcp__sennit__<name>`). */
export type SennitTool = { name: string; description: string; inputSchema: Record<string, unknown> }
export type ToolResult = { ok: true; text: string } | { ok: false; error: string }
export type ToolHost = {
  tools(): SennitTool[]
  call(name: string, args: unknown, ctx: { toolUseId: string | undefined }): Promise<ToolResult>
}

const SENNIT_SERVER = 'sennit'
const SENNIT_SERVER_VERSION = '0'

export interface ClaudeConnection {
  readonly pid: number
  readonly info: ConnectionInfo
  /** False once Claude has exited or its stdin is closed (it is being stopped). A request failing then is not Claude's answer. */
  readonly running: boolean
  send(id: string, text: string, mode: SendMode): void
  cancelMessage(id: string): Promise<void>
  interrupt(): Promise<void>
  stopTask(taskId: string): Promise<void>
  /** Resolves the id Claude resolved the model to. */
  setModel(model: string): Promise<string | undefined>
  /** `null` means the model's default. */
  setEffort(effort: string | null): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<string>
  taskOutput(taskId: string): Promise<TaskOutput>
  answer(decisionId: string, answer: DecisionAnswer): void
  stop(graceMs?: number): Promise<void>
  /** `via` says what ended the wait: the child's streams closing, or the grace timer after its 'exit'. */
  readonly exited: Promise<{ code: number | null; stderrTail: string; via: 'close' | 'grace' }>
}

type Deps = {
  gate: GateFn
  onEvent(e: NormalizedEvent): void
  onRaw?(dir: 'in' | 'out', frame: unknown): void
  /** The top-level text being written, as it grows; null when it ends. */
  onDraft?(draft: Draft | null): void
  sessionId: string
  /** How long to wait for the `initialize` reply before giving up and killing the child. Default 60 s. */
  startupTimeoutMs?: number
  /** How long interrupt and cancelMessage wait for Claude's answer before giving up (the process is left alone). Default 10 s. */
  controlTimeoutMs?: number
  /** Test seam: arms the start-up timeout (default `setTimeout`), so a test can fire it when it chooses. */
  startupTimer?: (fire: () => void, ms: number) => NodeJS.Timeout | undefined
  /** How long after the child's 'exit' to wait for its streams to close before reporting the exit anyway. Default 2 s. */
  exitGraceMs?: number
  /** How long `stop()` waits for the child to end on its own (after closing stdin) before killing it, when no grace is passed. Default 3 s. */
  stopGraceMs?: number
  /** Test seam: makes the kill-on-close job (default `createKillOnCloseJob`). */
  createJob?: () => KillOnCloseJob | null
  /** Sennit's own tools, hosted as the in-process MCP server `sennit`. Without it nothing is registered. */
  tools?: ToolHost
}

export type StartupRefusal = 'hooks_not_guaranteed' | 'cli_too_old' | 'exited'
export class StartupRefused extends Error {
  reason: StartupRefusal
  detail: string
  constructor(reason: StartupRefusal, message: string, detail: string) {
    super(message)
    this.name = 'StartupRefused'
    this.reason = reason
    this.detail = detail
  }
}

// The same fail-closed gate callback for tool calls and for the shell commands a skill's text runs (`!cmd`),
// which do not go through PreToolUse.
const GATE_HOOK = [{ hookCallbackIds: ['gate'], timeout: 30, onFailure: 'block' }]
const GATE_HOOKS = { PreToolUse: GATE_HOOK, PreSkillShellCommand: GATE_HOOK }
const SKILL_EVENT = 'PreSkillShellCommand'
const UNCLEAR = 'Sennit could not read this command with confidence.'
const ACTION_RANK: Record<string, number> = { allow: 0, ask: 1, block: 2 }
/** What a gate asked about, kept until Claude's permission prompt for that call turns it into a gate card. */
type GateAsk = { rule?: GateRule; unclear?: true; candidates?: GateRule[] }
const DEFAULT_DENY = 'The user denied this in Sennit.'
const DENY_WITH_NOTE = 'The user denied this in Sennit, with this note:'
const STDERR_TAIL_CHARS = 2048
export const DEFAULT_STARTUP_TIMEOUT_MS = 60_000
const DEFAULT_CONTROL_TIMEOUT_MS = 10_000
const DEFAULT_EXIT_GRACE_MS = 2000
const SUGGESTION_LABELS = new Map<unknown, string>([
  ['localSettings', 'saved to .claude/settings.local.json'],
  ['projectSettings', 'saved to .claude/settings.json'],
  ['userSettings', 'saved to ~/.claude/settings.json'],
  ['session', 'for this session'],
])

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const lastLine = (s: string) => s.trimEnd().split('\n').pop() ?? ''
export const exitedMessage = ({ code, stderrTail }: { code: number | null; stderrTail: string }) => {
  const why = lastLine(stderrTail)
  return `Claude exited during start-up${code === null ? '' : ` (code ${code})`}${why ? `: ${why}` : ''}`
}

/**
 * `CLAUDE_CODE_*` variables a person sets on purpose (provider, login, shell, limits). These reach
 * the session. Every other `CLAUDE_CODE_*` is treated as describing the Claude Code session that
 * started Sennit (its session id, messaging socket, entrypoint…) and is dropped, so a variable
 * Claude Code adds later is dropped too. Add a name here when a colleague's setting goes missing.
 */
export const PASS_THROUGH_ENV: ReadonlySet<string> = new Set([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_SHELL',
  'CLAUDE_CODE_SHELL_PREFIX',
  'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
])

/**
 * The session's environment: inherited minus `CLAUDECODE` and every `CLAUDE_CODE_*` not on
 * {@link PASS_THROUGH_ENV}, plus session state events.
 */
export function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    const k = process.platform === 'win32' ? key.toUpperCase() : key
    if (k === 'CLAUDECODE') continue
    if (k.startsWith('CLAUDE_CODE_') && !PASS_THROUGH_ENV.has(k)) continue
    env[key] = value
  }
  env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'
  return env
}

export function claudeArgs(launch: ClaudeLaunch): string[] {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-prompt-tool', 'stdio', '--permission-mode', launch.permissionMode, '--model', launch.model,
  ]
  if (launch.effort) args.push('--effort', launch.effort)
  if (launch.resumeId) args.push('--resume', launch.resumeId)
  if (launch.thinkingSummaries) args.push('--settings', JSON.stringify({ showThinkingSummaries: true }))
  if (launch.promptSuggestions) args.push('--prompt-suggestions')
  if (launch.briefFile) args.push('--append-system-prompt-file', launch.briefFile)
  for (const dir of launch.addDirs ?? []) args.push('--add-dir', dir)
  // Keep last: --allowedTools is variadic in the CLI and would swallow any flag placed after it.
  if (launch.allowedTools?.length) args.push('--allowedTools', launch.allowedTools.join(','))
  return args
}

/** Splits a text stream into lines; a line may span chunks and a chunk may hold several lines. */
export function createLineBuffer(onLine: (line: string) => void): { push(chunk: string): void; end(): void } {
  let rest = ''
  return {
    push(chunk) {
      rest += chunk
      let nl: number
      while ((nl = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, nl)
        rest = rest.slice(nl + 1)
        onLine(line.endsWith('\r') ? line.slice(0, -1) : line)
      }
    },
    end() {
      const line = rest
      rest = ''
      if (line) onLine(line)
    },
  }
}

export type SpawnedClaude = { child: ChildProcessWithoutNullStreams; pid: number; job: KillOnCloseJob | null }

/**
 * Spawn Claude in a process tree Sennit can clean up: on Windows inside a kill-on-close job object (`job`; null when
 * none is available, and then `killTree(pid)` is the cleanup), elsewhere as the leader of a new process group.
 */
export function spawnClaude(
  launch: { command: string; prefixArgs?: string[]; args: string[]; cwd: string; baseEnv?: NodeJS.ProcessEnv },
  createJob: () => KillOnCloseJob | null = createKillOnCloseJob,
): SpawnedClaude {
  const child = spawn(launch.command, [...(launch.prefixArgs ?? []), ...launch.args], {
    cwd: launch.cwd,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: 'pipe',
    windowsHide: true,
    env: childEnv(launch.baseEnv ?? process.env),
  })
  const pid = child.pid ?? -1
  let job = createJob()
  if (job && !(pid > 0 && job.assign(pid))) {
    // Not in the job, so closing it would kill nothing: use killTree instead.
    if (pid > 0) console.warn(`Sennit: could not put Claude (pid ${pid}) in a job object; using taskkill for cleanup.`)
    job.close()
    job = null
  }
  return { child, pid, job }
}

/** Spawn Claude, complete the `initialize` handshake (refusing CLIs that cannot guarantee the gate) and return the connection. */
export async function startClaude(launch: ClaudeLaunch, deps: Deps): Promise<ClaudeConnection> {
  const conn = new Connection(launch, deps)
  await conn.start()
  return conn
}

type OpenDecision = { requestId: string; input: Record<string, unknown>; suggestions?: unknown[]; elicitation: boolean }
type Pending = { resolve(v: unknown): void; reject(e: Error): void }

class Connection implements ClaudeConnection {
  readonly pid: number
  info: ConnectionInfo = { claudeSessionId: '', cliVersion: '', account: null, models: [] }
  readonly exited: Promise<{ code: number | null; stderrTail: string; via: 'close' | 'grace' }>

  private readonly launch: ClaudeLaunch
  private readonly deps: Deps
  private readonly child: ChildProcessWithoutNullStreams
  /** Windows only: kills everything Claude started when closed, even after Claude itself has gone. */
  private job: KillOnCloseJob | null
  private readonly drafts = new DraftTracker()
  private readonly lines = createLineBuffer((line) => this.onLine(line))
  private resolveExited!: (v: { code: number | null; stderrTail: string; via: 'close' | 'grace' }) => void
  private closed = false
  private ready = false
  private stopping = false
  private stderr = ''
  private lastSessionId: string | undefined
  private reqN = 0
  private readonly pending = new Map<string, Pending>()
  private readonly decisions = new Map<string, OpenDecision>()
  private readonly decisionByRequest = new Map<string, string>()
  private readonly gateAsks = new Map<string, GateAsk>() // tool_use_id -> what the gate asked about
  private startup: { resolve(): void; reject(e: Error): void; timer: NodeJS.Timeout | undefined } | undefined
  private initRequestId: string | undefined
  private held: NormalizedEvent[] = [] // events from before session.ready
  private muted = false // start-up failed: this session emits nothing more
  private exitTimer: NodeJS.Timeout | undefined
  /** Claude's last reported state was not idle: a turn is under way. */
  private turnRunning = false
  /** Sennit interrupted the turn under way, so its end is a stop, not a failure (Claude reports both as an error). */
  private stopRequested = false

  constructor(launch: ClaudeLaunch, deps: Deps) {
    this.launch = launch
    this.deps = deps
    this.exited = new Promise((resolve) => { this.resolveExited = resolve })
    const spawned = spawnClaude({ ...launch, args: claudeArgs(launch) }, deps.createJob)
    this.child = spawned.child
    this.pid = spawned.pid
    this.job = spawned.job
    this.child.stdout.setEncoding('utf8')
    this.child.stderr.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.lines.push(chunk))
    this.child.stderr.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-4 * STDERR_TAIL_CHARS) })
    // Writes racing the child's exit fail with EPIPE; the exit itself is reported through 'close'.
    this.child.stdin.on('error', () => {})
    this.child.stdout.on('error', () => {})
    this.child.stderr.on('error', () => {})
    this.child.on('error', (err) => {
      if (this.child.pid !== undefined) return
      this.stderr += `${err.message}\n`
      this.finish(null, null, 'close')
    })
    this.child.on('close', (code, signal) => this.finish(code, signal, 'close'))
    // 'close' waits for every stdio stream to end; a grandchild that inherited them can hold them open long after
    // Claude itself has gone. So once the child has exited, give the streams a short grace, then report the exit.
    this.child.on('exit', (code, signal) => {
      if (this.closed) return
      this.exitTimer = setTimeout(() => {
        this.child.stdin.destroy()
        this.child.stdout.destroy()
        this.child.stderr.destroy()
        this.finish(code, signal, 'grace')
      }, this.deps.exitGraceMs ?? DEFAULT_EXIT_GRACE_MS)
    })
  }

  /**
   * Send `initialize` and settle once it is answered (synchronously, in the reply's line handler), the child exits,
   * or the start-up timeout passes. Events are held until `session.ready` and dropped if start-up fails.
   */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ms = this.deps.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
      const fire = () => this.failStartup('exited', () => `Claude did not finish start-up within ${ms / 1000} s`)
      const timer = this.deps.startupTimer ? this.deps.startupTimer(fire, ms) : setTimeout(fire, ms)
      this.startup = { resolve, reject, timer }
      this.initRequestId = `sennit-${++this.reqN}`
      this.write({ type: 'control_request', request_id: this.initRequestId, request: { subtype: 'initialize', perTaskStopAffordance: true, hooks: GATE_HOOKS, ...(this.deps.tools ? { sdkMcpServers: [SENNIT_SERVER] } : {}) } })
    })
  }

  private onInitReply(r: Obj): void {
    if (r.subtype === 'error') {
      const detail = sanitizeText(str(r.error) ? r.error : 'initialize failed')
      return this.failStartup('hooks_not_guaranteed', () => `Claude refused Sennit's gate hook: ${detail}`, detail)
    }
    const reply: Obj = isObj(r.response) ? r.response : {}
    const version = str(reply.claude_code_version) ? parseVersionOutput(reply.claude_code_version) : null
    if (!version || compareVersions(version, MIN_CLI_VERSION) < 0) {
      return this.failStartup('cli_too_old',
        () => `Claude Code ${version ?? '(unknown version)'} is too old for Sennit, which needs ${MIN_CLI_VERSION} or newer. Update Claude Code.`,
        `claude_code_version: ${JSON.stringify(reply.claude_code_version ?? null)}`)
    }
    if (reply.hook_on_failure_supported !== true || reply.hooks_applied !== true) {
      return this.failStartup('hooks_not_guaranteed',
        () => `Claude Code ${version} cannot guarantee that Sennit's gates block when they fail, so Sennit will not run it. Update Claude Code.`,
        `hook_on_failure_supported: ${JSON.stringify(reply.hook_on_failure_supported ?? null)}, hooks_applied: ${JSON.stringify(reply.hooks_applied ?? null)}`)
    }
    const startup = this.startup
    if (!startup) return
    this.startup = undefined
    clearTimeout(startup.timer)
    this.info = {
      claudeSessionId: this.lastSessionId ?? this.launch.resumeId ?? '',
      cliVersion: version,
      account: parseAccount(reply.account),
      models: parseModels(reply.models),
    }
    this.ready = true
    this.deps.onEvent({ type: 'session.ready', ...this.info, models: [...this.info.models] })
    const held = this.held
    this.held = []
    for (const e of held) this.deps.onEvent(e)
    startup.resolve()
  }

  /**
   * End start-up as refused: from now on nothing reaches onEvent (held events are dropped), the child is stopped,
   * and the promise rejects once it has exited. `detail` defaults to the stderr tail.
   */
  private failStartup(reason: StartupRefusal, message: (exit: { code: number | null; stderrTail: string }) => string, detail?: string): void {
    const startup = this.startup
    if (!startup) return
    this.startup = undefined
    clearTimeout(startup.timer)
    this.muted = true
    this.held = []
    void this.stop().then(async () => {
      const exit = await this.exited
      startup.reject(new StartupRefused(reason, message(exit), detail ?? exit.stderrTail))
    })
  }

  send(id: string, text: string, mode: SendMode): void {
    this.assertRunning()
    // `now` alone only cancels a pending hook or permission prompt; a tool that is already running carries on until
    // it finishes. Interrupt first so a running command stops, then send. Stdin keeps the order.
    if (mode === 'now' && this.turnRunning) {
      this.stopRequested = true
      // If Claude never answers, the message still goes as `now`; nothing else is waiting on this reply.
      this.request({ subtype: 'interrupt' }, 'the interrupt').catch(() => {})
    }
    this.write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid: id, priority: mode })
  }

  async cancelMessage(id: string): Promise<void> {
    this.assertRunning()
    await this.request({ subtype: 'cancel_async_message', message_uuid: id }, 'the cancel request')
  }

  async interrupt(): Promise<void> {
    this.assertRunning()
    if (this.turnRunning) this.stopRequested = true
    await this.request({ subtype: 'interrupt' }, 'the interrupt')
  }

  async stopTask(taskId: string): Promise<void> {
    this.assertRunning()
    await this.request({ subtype: 'stop_task', task_id: taskId }, 'the stop request')
  }

  async setModel(model: string): Promise<string | undefined> {
    this.assertRunning()
    const r = await this.request({ subtype: 'set_model', model }, 'the model change')
    return isObj(r) && str(r.model) ? r.model : undefined
  }

  async setEffort(effort: string | null): Promise<void> {
    this.assertRunning()
    await this.request({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } }, 'the effort change')
  }

  async setPermissionMode(mode: PermissionMode): Promise<string> {
    this.assertRunning()
    const r = await this.request({ subtype: 'set_permission_mode', mode }, 'the permission mode change')
    return isObj(r) && str(r.mode) ? r.mode : mode
  }

  async taskOutput(taskId: string): Promise<TaskOutput> {
    this.assertRunning()
    const r = await this.request({ subtype: 'get_task_output', task_id: taskId }, 'the output request')
    const o = isObj(r) ? r : {}
    // A progress bar redraws its line with \r; keep what the line ends up showing. \r\n is an ordinary line end.
    const output = stripAnsi(str(o.output) ? o.output : '').replace(/\r\n/g, '\n').split('\n').map((l) => l.slice(l.lastIndexOf('\r') + 1)).join('\n')
    return { output, totalBytes: typeof o.total_bytes === 'number' ? o.total_bytes : output.length, truncated: o.truncated === true }
  }

  answer(decisionId: string, answer: DecisionAnswer): void {
    this.assertRunning()
    const d = this.decisions.get(decisionId)
    if (!d) throw new Error('decision not open')
    let response: Obj
    let outcome: DecisionOutcome
    if (d.elicitation) {
      response = { action: 'decline' }
      outcome = { kind: 'deny' }
    } else if (answer.kind === 'allow') {
      response = { behavior: 'allow', updatedInput: d.input, updatedPermissions: answer.alwaysAllow ? d.suggestions : undefined }
      outcome = answer.alwaysAllow ? { kind: 'allow', always: true } : { kind: 'allow' }
    } else if (answer.kind === 'deny') {
      // Claude reads the message as the tool's error output: say who denied it, or a bare note reads like a failure.
      response = { behavior: 'deny', message: answer.message ? `${DENY_WITH_NOTE}\n\n${answer.message}` : DEFAULT_DENY }
      // The default text goes to Claude; only the user's own note is recorded.
      outcome = answer.message ? { kind: 'deny', message: answer.message } : { kind: 'deny' }
    } else if (answer.kind === 'answers') {
      response = { behavior: 'allow', updatedInput: { ...d.input, answers: answer.answers } }
      outcome = { kind: 'answers', answers: answer.answers }
    } else throw new Error('unknown answer kind')
    this.decisions.delete(decisionId)
    this.decisionByRequest.delete(d.requestId)
    this.reply(d.requestId, response)
    this.emit({ type: 'decision.closed', id: decisionId, how: 'answered', outcome })
  }

  async stop(graceMs = this.deps.stopGraceMs ?? 3000): Promise<void> {
    if (!this.closed) {
      this.stopping = true
      this.child.stdin.end()
      let timer: NodeJS.Timeout | undefined
      const timedOut = await Promise.race([
        this.exited.then(() => false),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), graceMs) }),
      ])
      clearTimeout(timer)
      if (timedOut && !this.closed) {
        try {
          if (this.job) this.job.close() // kills the whole tree; finish() reports the exit
          else await killTree(this.pid)
        } catch {
          // Nothing more to try (an unexpected kill error); still wait for the exit below.
        }
      }
    }
    await this.exited
  }

  get running(): boolean {
    return !this.closed && this.child.stdin.writable
  }

  // --- internals ---

  private assertRunning(): void {
    if (!this.running) throw new Error('session not running')
  }

  /** Events wait for session.ready, and stop for good once start-up has failed. */
  private emit(e: NormalizedEvent): void {
    if (this.muted) return
    if (!this.ready) this.held.push(e)
    else this.deps.onEvent(e)
  }

  private write(frame: Obj): void {
    if (this.closed || !this.child.stdin.writable) return
    this.deps.onRaw?.('out', frame)
    this.child.stdin.write(JSON.stringify(frame) + '\n')
  }

  /** Send a control request; it fails if Claude has not answered within the control timeout (the process is left alone). */
  private request(request: Obj, what: string): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('session not running'))
    const request_id = `sennit-${++this.reqN}`
    const ms = this.deps.controlTimeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(request_id)) return
        reject(new Error(`Claude did not answer ${what} within ${ms / 1000} s`))
      }, ms)
      const done = (settle: () => void) => { clearTimeout(timer); settle() }
      this.pending.set(request_id, { resolve: (v) => done(() => resolve(v)), reject: (e) => done(() => reject(e)) })
      this.write({ type: 'control_request', request_id, request })
    })
  }

  private reply(requestId: string, response: Obj): void {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let frame: unknown
    try {
      frame = JSON.parse(line)
    } catch {
      this.deps.onRaw?.('in', line)
      return
    }
    // Text deltas are the bulk of the stream and the finished text holds all of them: keep them out of the raw log.
    if (!(isObj(frame) && frame.type === 'stream_event' && isObj(frame.event) && frame.event.type === 'content_block_delta')) this.deps.onRaw?.('in', frame)
    if (!isObj(frame)) return
    if (str(frame.session_id) && frame.session_id) {
      this.lastSessionId = frame.session_id
      if (this.ready) this.info.claudeSessionId = frame.session_id
    }
    switch (frame.type) {
      case 'control_response': return this.onControlResponse(frame)
      case 'control_request': return this.onControlRequest(frame)
      case 'control_cancel_request': return this.onCancel(frame)
      default:
        for (const e of translateFrame(frame)) this.emit(this.trackTurn(e))
        this.reportDraft(frame)
    }
  }

  private reportDraft(frame: Obj): void {
    const draft = this.drafts.onFrame(frame)
    if (draft !== undefined) this.deps.onDraft?.(draft)
  }

  /**
   * Follow whether a turn is under way, and mark the end of a turn Sennit interrupted as stopped. Only state events
   * say whether Claude is busy: a turn's end is not enough, because a queued message's turn follows it with no idle
   * in between (2.1.337, spikes/stream-json/logs/p3-interrupt-send.jsonl).
   */
  private trackTurn(e: NormalizedEvent): NormalizedEvent {
    if (e.type === 'state') {
      this.turnRunning = e.state !== 'idle'
      return e
    }
    if (e.type !== 'turn.done') return e
    const stopped = this.stopRequested && !e.ok
    this.stopRequested = false
    return stopped ? { ...e, stopped: true } : e
  }

  private onControlResponse(frame: Obj): void {
    const r = frame.response
    if (!isObj(r) || !str(r.request_id)) return
    if (r.request_id === this.initRequestId) return this.onInitReply(r)
    const p = this.pending.get(r.request_id)
    if (!p) return
    this.pending.delete(r.request_id)
    if (r.subtype === 'error') p.reject(new Error(sanitizeText(str(r.error) ? r.error : 'control request failed')))
    else p.resolve(r.response ?? {})
  }

  private onControlRequest(frame: Obj): void {
    const requestId = frame.request_id
    const req: Obj = isObj(frame.request) ? frame.request : {}
    if (!str(requestId)) return
    switch (req.subtype) {
      case 'hook_callback': return this.reply(requestId, this.hookReply(req))
      case 'can_use_tool': return this.openPermission(requestId, req)
      case 'elicitation': return this.openElicitation(requestId, req)
      case 'mcp_message': return this.onMcpMessage(requestId, req)
      default: {
        const text = `Sennit does not support ${sanitizeText(String(req.subtype))}`
        this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: text } })
        this.emit({ type: 'notice', level: 'warning', text })
      }
    }
  }

  /** Answer one JSON-RPC message for the `sennit` MCP server (wire format: spikes/sdk-mcp/FINDINGS.md). */
  private onMcpMessage(requestId: string, req: Obj): void {
    const host = this.deps.tools
    const msg = req.message
    if (host && req.server_name === SENNIT_SERVER && !isObj(msg)) {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'Malformed MCP message for server sennit' } })
      return
    }
    if (!host || req.server_name !== SENNIT_SERVER || !isObj(msg)) {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Sennit has no MCP server ${sanitizeText(String(req.server_name))}` } })
      return
    }
    const answer = (body: Obj) => this.reply(requestId, { mcp_response: { jsonrpc: '2.0', id: msg.id, ...body } })
    const params: Obj = isObj(msg.params) ? msg.params : {}
    if (msg.id === undefined) { // a notification: the SDK's dummy ack
      this.reply(requestId, { mcp_response: { jsonrpc: '2.0', result: {}, id: 0 } })
      return
    }
    try {
      this.dispatchMcp(host, msg, params, answer)
    } catch (e) {
      answer({ error: { code: -32603, message: `Sennit tool host failed: ${sanitizeText(e instanceof Error ? e.message : String(e))}` } })
    }
  }

  private dispatchMcp(host: ToolHost, msg: Obj, params: Obj, answer: (body: Obj) => void): void {
    switch (msg.method) {
      case 'initialize':
        return answer({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SENNIT_SERVER, version: SENNIT_SERVER_VERSION } } })
      case 'tools/list':
        return answer({ result: { tools: host.tools() } })
      case 'tools/call': {
        const meta = isObj(params._meta) ? params._meta : {}
        const toolUseId = str(meta['claudecode/toolUseId']) ? meta['claudecode/toolUseId'] : undefined
        const name = str(params.name) ? params.name : ''
        void (async (): Promise<ToolResult> => {
          try {
            const r: unknown = await host.call(name, params.arguments, { toolUseId })
            if (isObj(r) && r.ok === true && str(r.text)) return { ok: true, text: r.text }
            if (isObj(r) && r.ok === false && str(r.error)) return { ok: false, error: r.error }
            return { ok: false, error: 'Sennit tool error: the tool returned an invalid result' }
          }
          catch (e) { return { ok: false, error: `Sennit tool error: ${e instanceof Error ? e.message : String(e)}` } }
        })().then((r) => {
          const text = sanitizeText(r.ok ? r.text : r.error)
          answer({ result: r.ok ? { content: [{ type: 'text', text }] } : { isError: true, content: [{ type: 'text', text }] } })
        })
        return
      }
      default:
        return answer({ error: { code: -32601, message: `Method not found: ${sanitizeText(String(msg.method))}` } })
    }
  }

  /**
   * The gate, for PreToolUse and PreSkillShellCommand. Pass-through is an empty reply; anything unexpected fails
   * toward ask. Our `gate` callback is gated whatever its event is called, so a renamed event can't turn gated calls
   * into pass-throughs. The reply names the event it was asked with.
   *
   * A skill's shell command has no `can_use_tool` follow-up, so there it cannot ask: an ask becomes a deny, and
   * every deny leaves a notice so the person sees what happened.
   */
  private hookReply(req: Obj): Obj {
    const input = isObj(req.input) ? req.input : {}
    if (req.callback_id !== 'gate' && input.hook_event_name !== 'PreToolUse') return {}
    const eventName = str(input.hook_event_name) && input.hook_event_name ? input.hook_event_name : 'PreToolUse'
    const skill = eventName === SKILL_EVENT
    const toolName = str(input.tool_name) ? input.tool_name : ''
    const toolUseId = str(input.tool_use_id) ? input.tool_use_id : str(req.tool_use_id) ? req.tool_use_id : ''
    const agentId = str(input.agent_id) ? input.agent_id : undefined
    // A skill command names the shell that runs it; without one, check it as both and keep the stricter verdict.
    const names = skill && !toolName ? ['Bash', 'PowerShell'] : [toolName]
    let verdict: GateVerdict | undefined
    let failure: string | undefined
    try {
      for (const name of names) {
        const v = this.deps.gate({ toolName: name, toolInput: input.tool_input, toolUseId, agentId })
        if (verdict === undefined || (ACTION_RANK[v?.action] ?? 1) > (ACTION_RANK[verdict?.action] ?? 1)) verdict = v
      }
    } catch (e) {
      failure = `Sennit gate error: ${sanitizeText(e instanceof Error ? e.message : String(e))}`
      this.emit({ type: 'notice', level: 'warning', text: failure })
      verdict = undefined
    }
    const rule = verdict?.rule
    const label = rule ? (rule.pattern ? `${rule.tool} ${rule.pattern}` : rule.tool) : toolName || 'shell'
    const unclear = verdict?.unclear === true
    const candidates = unclear && verdict?.candidates?.length ? verdict.candidates : undefined
    const mayRun = candidates ? ` It may run something these gates ask about: ${candidates.map((r) => r.pattern || r.tool).join(', ')}.` : ''
    if (failure === undefined && verdict?.action === 'allow') return {}
    if (failure === undefined && verdict?.action === 'block') {
      return this.gateDeny(eventName, rule?.reason ?? `Blocked by your Sennit gate "${label}". Do not retry; ask the user.${unclear ? ` ${UNCLEAR}` : ''}`, skill ? input : undefined)
    }
    if (skill) {
      // Only a rule with the same tool and pattern replaces a gate; a narrower allow loses to it (strictest wins).
      const fix = rule ? " To run it, set that rule to allow, either in your gates or with a project rule of the same tool and pattern. A narrower allow rule won't override it." : ''
      const reason = `Sennit gate: '${label}' needs approval; skill commands can't be approved interactively.${fix}`
      return this.gateDeny(eventName, unclear || !rule ? `${reason} ${UNCLEAR}${mayRun}` : reason, input)
    }
    const ask: GateAsk = failure !== undefined ? {} : { ...(rule ? { rule } : {}), ...(unclear ? { unclear: true as const } : {}), ...(candidates ? { candidates } : {}) }
    return this.gateAsk(eventName, toolUseId, ask, failure ?? `Sennit gate: ${label}${unclear ? `. ${UNCLEAR}${mayRun}` : ''}`)
  }

  private gateAsk(eventName: string, toolUseId: string, ask: GateAsk, reason: string): Obj {
    if (toolUseId) this.gateAsks.set(toolUseId, ask)
    return { hookSpecificOutput: { hookEventName: eventName, permissionDecision: 'ask', permissionDecisionReason: reason } }
  }

  /** A deny reply; for a skill command (`skillInput` given) also a notice naming the skill and the command. */
  private gateDeny(eventName: string, reason: string, skillInput?: Obj): Obj {
    if (skillInput) {
      const name = str(skillInput.command_name) && skillInput.command_name ? `the skill "${sanitizeText(skillInput.command_name)}"` : 'a skill'
      const toolInput: Obj = isObj(skillInput.tool_input) ? skillInput.tool_input : {}
      const command = str(toolInput.command) ? sanitizeText(toolInput.command).replace(/\s+/g, ' ').trim().slice(0, 200) : ''
      this.emit({ type: 'notice', level: 'warning', text: `Sennit denied a command from ${name}${command ? ` (${command})` : ''}: ${reason}` })
    }
    return { hookSpecificOutput: { hookEventName: eventName, permissionDecision: 'deny', permissionDecisionReason: reason } }
  }

  private openPermission(requestId: string, req: Obj): void {
    const toolName = str(req.tool_name) ? req.tool_name : ''
    const toolUseId = str(req.tool_use_id) ? req.tool_use_id : undefined
    const gated = toolUseId !== undefined && this.gateAsks.has(toolUseId)
    const ask = toolUseId !== undefined ? this.gateAsks.get(toolUseId) : undefined
    if (toolUseId !== undefined) this.gateAsks.delete(toolUseId)
    const kind: DecisionKind = toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : gated ? 'gate' : 'permission'
    const decision = this.newDecision(kind, toolName, isObj(req.input) ? req.input : {}, req.decision_reason)
    if (toolUseId !== undefined) decision.toolUseId = toolUseId
    if (kind === 'gate' && ask) {
      if (ask.rule) decision.gateRule = ask.rule
      if (ask.unclear) decision.gateUnclear = true
      if (ask.candidates) decision.gateCandidates = ask.candidates
    }
    const suggestions = Array.isArray(req.permission_suggestions) && req.permission_suggestions.length > 0 && req.suppress_always_allow_rule !== true
      ? req.permission_suggestions as unknown[]
      : undefined
    if (suggestions) {
      decision.suggestions = suggestions
      const label = SUGGESTION_LABELS.get((suggestions[0] as Obj | null)?.destination)
      if (label) decision.suggestionLabel = label
    }
    this.track(requestId, decision, false)
  }

  private openElicitation(requestId: string, req: Obj): void {
    const { subtype: _subtype, ...input } = req
    const decision = this.newDecision('other', str(req.mcp_server_name) ? req.mcp_server_name : 'elicitation', input, req.message)
    this.track(requestId, decision, true)
  }

  private newDecision(kind: DecisionKind, toolName: string, input: Record<string, unknown>, reason: unknown): Decision {
    const decision: Decision = { id: randomUUID(), sessionId: this.deps.sessionId, createdAt: new Date().toISOString(), kind, toolName, input }
    if (str(reason)) decision.reason = sanitizeText(reason)
    return decision
  }

  private track(requestId: string, decision: Decision, elicitation: boolean): void {
    this.decisions.set(decision.id, { requestId, input: decision.input, suggestions: decision.suggestions, elicitation })
    this.decisionByRequest.set(requestId, decision.id)
    this.emit({ type: 'decision.open', decision })
  }

  private onCancel(frame: Obj): void {
    if (!str(frame.request_id)) return
    const id = this.decisionByRequest.get(frame.request_id)
    if (id === undefined) return
    this.decisionByRequest.delete(frame.request_id)
    this.decisions.delete(id)
    this.emit({ type: 'decision.closed', id, how: 'withdrawn' })
  }

  /** Runs once, on 'close', 2 s after 'exit', or on a failed spawn: flush output, withdraw decisions, report the exit. */
  private finish(code: number | null, signal: NodeJS.Signals | null, via: 'close' | 'grace'): void {
    if (this.closed) return
    clearTimeout(this.exitTimer)
    this.lines.end()
    this.closed = true
    // Claude is gone; whatever it left behind goes too. Windows: close the job. Elsewhere the group outlives its leader.
    if (this.job) this.job.close()
    else if (process.platform !== 'win32') void killTree(this.pid).catch(() => {})
    this.failStartup('exited', exitedMessage) // no-op once start-up has settled
    const stderrTail = sanitizeText(this.stderr).slice(-STDERR_TAIL_CHARS)
    for (const p of this.pending.values()) p.reject(new Error('session not running'))
    this.pending.clear()
    for (const id of this.decisions.keys()) this.emit({ type: 'decision.closed', id, how: 'withdrawn' })
    this.decisions.clear()
    this.decisionByRequest.clear()
    this.gateAsks.clear()
    if (this.ready) {
      let reason = this.stopping ? 'stopped' : signal ? `killed by ${signal}` : code === 0 ? 'exited' : `exited with code ${code}`
      const why = lastLine(stderrTail)
      if (!this.stopping && code !== 0 && why) reason += `: ${why}`
      this.emit({ type: 'session.exited', code, reason })
    }
    this.resolveExited({ code, stderrTail, via })
  }
}

export function parseAccount(v: unknown): AccountInfo | null {
  if (!isObj(v)) return null
  const account: AccountInfo = {}
  if (str(v.email)) account.email = v.email
  if (str(v.organization)) account.organization = v.organization
  if (str(v.subscriptionType)) account.subscriptionType = v.subscriptionType
  return account
}

export function parseModels(v: unknown): ModelInfo[] {
  if (!Array.isArray(v)) return []
  return v.filter((m): m is Obj => isObj(m) && str(m.value)).map((m) => {
    const model: ModelInfo = { value: m.value, displayName: str(m.displayName) ? m.displayName : m.value }
    if (str(m.description)) model.description = m.description
    if (Array.isArray(m.supportedEffortLevels)) model.supportedEffortLevels = m.supportedEffortLevels.filter(str)
    return model
  })
}
