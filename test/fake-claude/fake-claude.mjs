// Scriptable fake `claude` for protocol tests. Run as `node fake-claude.mjs <claude args>` with
//   FAKE_CLAUDE_SCENARIO=<scenario json>  FAKE_CLAUDE_TRANSCRIPT=<file>
// Every frame received on stdin is appended to the transcript (first line: argv, pid, cwd and env as
// seen; unset env vars are recorded as null).
//
// Scenario `"recordEof": true` also records { eof: true } in the transcript when stdin closes, so a test can wait for it.
//
// Scenario `"noInitReply": true` records initialize but never answers it (no system/init either);
// the steps still run, so `[{ "sleep": 60000 }]` makes a CLI that hangs in start-up.
//
// Scenario `"initBeforeReply": true` emits system/init before the initialize response instead of after it, so the
// host handles it (held until ready) while its start is still in flight.
//
// Scenario steps run in order:
//   { expect: 'user' | 'interrupt' }   wait for the next such frame (a user frame with a uuid gets command_lifecycle
//        'queued' on arrival and 'started' when this step takes it). Interrupts are always answered
//        { still_queued: [] } immediately on arrival; `expect: 'interrupt'` just waits until an
//        interrupt has been received (earlier unconsumed ones count).
//   { lifecycle: 'started'|'completed'|'cancelled' }  command_lifecycle for the latest user frame with a uuid
//   { emit: frame }                    write a frame (session_id and uuid added if absent)
//   { hook: {...}, as?, callback_id? } hook_callback control_request (callback_id default 'gate'). The input's
//        hook_event_name defaults to PreToolUse; set it in `hook` for another event, e.g. a skill's shell
//        command: { hook: { hook_event_name: 'PreSkillShellCommand', tool_name, tool_input: { command }, command_name } }
//   { canUseTool: {...}, as? }         can_use_tool control_request
//        Without `as` the step waits for the host's control_response. With `as` it does NOT wait
//        (so later steps can run while the request stays pending); use { await: name } to wait.
//   { await: name }                    wait for the response to a named request
//   { cancel: name }                   send control_cancel_request for a named request
//   { sleep: ms } { stderr: text } { exit: code }
//   { grandchild: { ms } }             spawn a detached, unref'd node process that sleeps `ms` (stdio ignored) and record
//        { grandchildPid } in the transcript; it outlives the fake, to test that the host cleans up the tree
//   { mcp: { method, params?, notification? }, server?, as? }   mcp_message control_request to MCP server `server`
//        (default 'sennit') with an auto-numbered JSON-RPC id (none when `notification`); waits for the reply unless `as`.
//        A reply with `isError` fails the scenario (exit 3), here or at the `await` step, unless the step sets allowError: true
//   { sh: command }                    run `command` in a shell (cmd.exe on Windows, sh on POSIX) in the fake's cwd,
//        stdio ignored, and record { sh, ok } in the transcript; a failing command records ok: false and the steps carry on.
//        Keep the quoting portable to both shells: double quotes outside, single quotes inside (e.g. node -e "...").
// Before a step runs, every string value in it that is exactly "$ENV:NAME" is replaced with process.env.NAME (an
// all-digit value becomes a number, since JSON ids can't come from the environment otherwise); an unset NAME fails the
// scenario (exit 3). A string that only contains "$ENV:" is left as it is.
// Scenario `"controlReplies": { "<subtype>": {...response} }`: a control request with a listed subtype gets that
// response instead of `{}`. The key `"<subtype>!error"` answers { subtype: 'error', error: <value> }. The key
// `"<subtype>!exit"` answers nothing: the fake exits with that code (a CLI that dies while a request is out).
// Scenario `"controlEmits": { "<subtype>": [frame, ...] }`: before answering a control request with that subtype, emit
// these frames (session_id and uuid added if absent), as the real CLI can report a change before its control response.
//
// After the last step the fake waits for stdin EOF and exits 0. Scenario errors exit 3, including
// stdin EOF while a step is still waiting for a frame or response. EOF does not cut short
// sleep/stderr/exit steps (a real CLI keeps running after the host closes stdin).
import { execSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'

const argv = process.argv.slice(2)
const fail = (msg) => {
  process.stderr.write(`fake-claude: ${msg}\n`, () => process.exit(3))
}

const scenarioPath = process.env.FAKE_CLAUDE_SCENARIO
const transcriptPath = process.env.FAKE_CLAUDE_TRANSCRIPT
const record = (obj) => { if (transcriptPath) fs.appendFileSync(transcriptPath, JSON.stringify(obj) + '\n') }
record({
  argv,
  pid: process.pid,
  cwd: process.cwd(),
  env: {
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS ?? null,
    CLAUDECODE: process.env.CLAUDECODE ?? null,
  },
})

let scenario
try {
  scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'))
  if (!Array.isArray(scenario.steps)) throw new Error('"steps" must be an array')
} catch (e) {
  fail(`cannot load scenario ${scenarioPath}: ${e.message}`)
}

const argAfter = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined }
const sessionId = argAfter('--resume') ?? scenario?.sessionId ?? 'fake-session'

const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
const emit = (frame) => write({ session_id: sessionId, uuid: randomUUID(), ...frame })

// Inbound frame plumbing: buffered queues plus waiters, so no step ever blocks stdin reading.
const queues = { user: [], interrupt: [] }
const waiters = { user: [], interrupt: [] }
const responses = new Map() // request_id -> response frame
const responseWaiters = new Map() // request_id -> resolve
let eof = false
let stepsDone = false
const pendingWaits = new Set() // reject functions of waits still pending
let lastUserUuid = null

const wait = (what, register) => new Promise((resolve, reject) => {
  if (eof) return reject(new Error(`stdin closed while waiting for ${what}`))
  const entry = () => reject(new Error(`stdin closed while waiting for ${what}`))
  pendingWaits.add(entry)
  register((v) => { pendingWaits.delete(entry); resolve(v) })
})

const deliver = (kind, frame) => {
  const w = waiters[kind].shift()
  if (w) w(frame); else queues[kind].push(frame)
}
const nextFrame = (kind) => queues[kind].length
  ? Promise.resolve(queues[kind].shift())
  : wait(kind, (done) => waiters[kind].push(done))

let initialized = false
const named = new Map() // as -> request_id
let reqN = 0
let rpcN = 0

const onFrame = (frame) => {
  if (!initialized) {
    if (frame.type !== 'control_request' || frame.request?.subtype !== 'initialize') {
      return fail(`first frame must be control_request/initialize, got ${JSON.stringify(frame).slice(0, 200)}`)
    }
    initialized = true
    if (!scenario.noInitReply) {
      const init = () => emit({
        type: 'system', subtype: 'init', model: argAfter('--model') ?? 'fake-model',
        cwd: process.cwd(), permissionMode: argAfter('--permission-mode') ?? 'default',
      })
      if (scenario.initBeforeReply) init()
      write({
        type: 'control_response',
        response: { subtype: 'success', request_id: frame.request_id, response: { ...(scenario.initialize ?? {}) } },
      })
      if (!scenario.initBeforeReply) init()
    }
    runSteps().catch((e) => fail(e.message))
    return
  }
  switch (frame.type) {
    case 'user':
      if (frame.uuid) lastUserUuid = frame.uuid
      if (frame.uuid) emit({ type: 'command_lifecycle', command_uuid: frame.uuid, state: 'queued' })
      return deliver('user', frame)
    case 'control_request':
      if (frame.request?.subtype === 'interrupt') {
        write({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { still_queued: [] } } })
        return deliver('interrupt', frame)
      }
      for (const f of scenario.controlEmits?.[frame.request?.subtype] ?? []) emit(f)
      if (frame.request?.subtype && scenario.controlReplies) {
        const sub = frame.request.subtype
        const exitCode = scenario.controlReplies[`${sub}!exit`]
        if (exitCode !== undefined) return process.stderr.write('', () => process.stdout.write('', () => process.exit(exitCode)))
        const err = scenario.controlReplies[`${sub}!error`]
        if (err !== undefined) return write({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: err } })
        const reply = scenario.controlReplies[sub]
        if (reply !== undefined) return write({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: reply } })
      }
      // Anything else (set_model, ...) is acknowledged with an empty success.
      return write({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
    case 'control_response': {
      const id = frame.response?.request_id
      responses.set(id, frame)
      const w = responseWaiters.get(id)
      if (w) { responseWaiters.delete(id); w(frame) }
      return
    }
    default:
      return // other frames are only recorded in the transcript
  }
}

const waitResponse = (id) => responses.has(id)
  ? Promise.resolve(responses.get(id))
  : wait(`response to ${id}`, (done) => responseWaiters.set(id, done))

const sendRequest = (request, as) => {
  const request_id = `fake-req-${++reqN}`
  if (as) named.set(as, request_id)
  write({ type: 'control_request', request_id, request })
  return request_id
}
/** Request ids of mcp steps whose tool reply must not be an error (those without `allowError`). */
const mcpChecked = new Set()
/** Throws (a scenario error) when a checked mcp step's reply has `isError`. */
const checkMcpReply = (id, frame) => {
  if (!mcpChecked.has(id)) return
  const result = frame?.response?.response?.mcp_response?.result
  if (result?.isError) throw new Error(`mcp reply to ${id} is an error: ${JSON.stringify(result.content ?? result).slice(0, 500)}`)
}
const requestId = (name) => {
  const id = named.get(name)
  if (!id) throw new Error(`unknown request name "${name}"`)
  return id
}

/** The step with each "$ENV:NAME" string value replaced; throws on an unset NAME. */
const withEnv = (v) => {
  if (typeof v === 'string') {
    const m = /^\$ENV:([A-Za-z_][A-Za-z0-9_]*)$/.exec(v)
    if (!m) return v
    const value = process.env[m[1]]
    if (value === undefined) throw new Error(`$ENV:${m[1]} is not set`)
    return /^\d+$/.test(value) ? Number(value) : value
  }
  if (Array.isArray(v)) return v.map(withEnv)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withEnv(x)]))
  return v
}

async function runSteps() {
  for (const raw of scenario.steps) {
    const step = withEnv(raw)
    if (step.expect === 'user') {
      // Taking a message is where the real CLI starts it.
      const frame = await nextFrame('user')
      if (frame.uuid) emit({ type: 'command_lifecycle', command_uuid: frame.uuid, state: 'started' })
    } else if (step.expect === 'interrupt') {
      await nextFrame('interrupt')
    } else if (step.expect !== undefined) throw new Error(`unknown expect "${step.expect}"`)
    else if (step.emit) emit(step.emit)
    else if (step.hook || step.canUseTool) {
      const request = step.hook
        ? { subtype: 'hook_callback', callback_id: step.callback_id ?? 'gate', input: { hook_event_name: 'PreToolUse', ...step.hook } }
        : { subtype: 'can_use_tool', ...step.canUseTool }
      const id = sendRequest(request, step.as)
      if (!step.as) await waitResponse(id)
    } else if (step.await !== undefined) {
      const id = requestId(step.await)
      checkMcpReply(id, await waitResponse(id))
    }
    else if (step.lifecycle) {
      if (!lastUserUuid) throw new Error('lifecycle step before any user frame with a uuid')
      emit({ type: 'command_lifecycle', command_uuid: lastUserUuid, state: step.lifecycle })
    } else if (step.cancel) write({ type: 'control_cancel_request', request_id: requestId(step.cancel) })
    else if (step.sleep !== undefined) await new Promise((r) => setTimeout(r, step.sleep))
    else if (step.mcp) {
      const message = { jsonrpc: '2.0', ...(step.mcp.notification ? {} : { id: rpcN++ }), method: step.mcp.method, ...(step.mcp.params ? { params: step.mcp.params } : {}) }
      const id = sendRequest({ subtype: 'mcp_message', server_name: step.server ?? 'sennit', message }, step.as)
      if (!step.allowError) mcpChecked.add(id)
      if (!step.as) checkMcpReply(id, await waitResponse(id))
    } else if (step.grandchild) {
      const g = spawn(process.execPath, ['-e', `setTimeout(()=>{}, ${Number(step.grandchild.ms)})`], { detached: process.platform === 'win32', stdio: 'ignore' }) // win32: leave libuv's job; POSIX: stay in Claude's process group so killTree(-pid) reaches it
      g.unref()
      record({ grandchildPid: g.pid })
    } else if (step.sh !== undefined) {
      let ok = true
      try { execSync(step.sh, { cwd: process.cwd(), stdio: 'ignore', shell: true }) } catch { ok = false }
      record({ sh: step.sh, ok })
    } else if (step.stderr !== undefined) process.stderr.write(String(step.stderr) + '\n')
    else if (step.exit !== undefined) {
      // Flush stderr and stdout first: pipes are asynchronous on macOS, and exit() would drop queued text.
      return process.stderr.write('', () => process.stdout.write('', () => process.exit(step.exit)))
    } else throw new Error(`unknown step ${JSON.stringify(step)}`)
  }
  // Out of steps: stay alive until stdin EOF (close handler below).
  stepsDone = true
  if (eof) process.stdout.write('', () => process.exit(0))
}

if (scenario) {
  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let frame
    try { frame = JSON.parse(line) } catch { record({ nonJson: line }); return fail(`non-JSON line on stdin: ${line.slice(0, 200)}`) }
    record(frame)
    onFrame(frame)
  })
  rl.on('close', () => {
    eof = true
    if (scenario.recordEof) record({ eof: true })
    if (stepsDone) return process.stdout.write('', () => process.exit(0))
    if (!initialized) return fail('stdin closed before initialize')
    // Reject waits still pending; running sleep/stderr/exit steps are left alone.
    for (const reject of [...pendingWaits]) reject()
    pendingWaits.clear()
  })
}
