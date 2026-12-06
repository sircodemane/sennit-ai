// Scriptable fake `claude` for protocol tests. Run as `node fake-claude.mjs <claude args>` with
//   FAKE_CLAUDE_SCENARIO=<scenario json>  FAKE_CLAUDE_TRANSCRIPT=<file>
// Every frame received on stdin is appended to the transcript (first line: argv + env as seen;
// unset env vars are recorded as null).
//
// Scenario steps run in order:
//   { expect: 'user' | 'interrupt' }   wait for the next such frame (interrupt is answered { still_queued: [] })
//   { emit: frame }                    write a frame (session_id and uuid added if absent)
//   { hook: {...}, as? }               hook_callback control_request (callback_id 'gate', PreToolUse)
//   { canUseTool: {...}, as? }         can_use_tool control_request
//        Without `as` the step waits for the host's control_response. With `as` it does NOT wait
//        (so later steps can run while the request stays pending); use { await: name } to wait.
//   { await: name }                    wait for the response to a named request
//   { cancel: name }                   send control_cancel_request for a named request
//   { sleep: ms } { stderr: text } { exit: code }
// After the last step the fake waits for stdin EOF and exits 0. Scenario errors exit 3.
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
let eofRejecters = []

const deliver = (kind, frame) => {
  const w = waiters[kind].shift()
  if (w) w(frame); else queues[kind].push(frame)
}
const nextFrame = (kind) => new Promise((resolve, reject) => {
  if (queues[kind].length) return resolve(queues[kind].shift())
  if (eof) return reject(new Error(`stdin closed while waiting for ${kind}`))
  waiters[kind].push(resolve)
  eofRejecters.push(() => reject(new Error(`stdin closed while waiting for ${kind}`)))
})

let initialized = false
const named = new Map() // as -> request_id
let reqN = 0

const onFrame = (frame) => {
  if (!initialized) {
    if (frame.type !== 'control_request' || frame.request?.subtype !== 'initialize') {
      return fail(`first frame must be control_request/initialize, got ${JSON.stringify(frame).slice(0, 200)}`)
    }
    initialized = true
    write({
      type: 'control_response',
      response: { subtype: 'success', request_id: frame.request_id, response: { ...(scenario.initialize ?? {}) } },
    })
    emit({
      type: 'system', subtype: 'init', model: argAfter('--model') ?? 'fake-model',
      cwd: process.cwd(), permissionMode: argAfter('--permission-mode') ?? 'default',
    })
    runSteps().catch((e) => fail(e.message))
    return
  }
  switch (frame.type) {
    case 'user':
      if (frame.uuid) emit({ type: 'command_lifecycle', command_uuid: frame.uuid, state: 'queued' })
      return deliver('user', frame)
    case 'control_request':
      if (frame.request?.subtype === 'interrupt') return deliver('interrupt', frame)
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
  : new Promise((resolve) => responseWaiters.set(id, resolve))

const sendRequest = (request, as) => {
  const request_id = `fake-req-${++reqN}`
  if (as) named.set(as, request_id)
  write({ type: 'control_request', request_id, request })
  return request_id
}
const requestId = (name) => {
  const id = named.get(name)
  if (!id) throw new Error(`unknown request name "${name}"`)
  return id
}

async function runSteps() {
  for (const step of scenario.steps) {
    if (step.expect === 'user') await nextFrame('user')
    else if (step.expect === 'interrupt') {
      const f = await nextFrame('interrupt')
      write({ type: 'control_response', response: { subtype: 'success', request_id: f.request_id, response: { still_queued: [] } } })
    } else if (step.expect !== undefined) throw new Error(`unknown expect "${step.expect}"`)
    else if (step.emit) emit(step.emit)
    else if (step.hook || step.canUseTool) {
      const request = step.hook
        ? { subtype: 'hook_callback', callback_id: 'gate', input: { hook_event_name: 'PreToolUse', ...step.hook } }
        : { subtype: 'can_use_tool', ...step.canUseTool }
      const id = sendRequest(request, step.as)
      if (!step.as) await waitResponse(id)
    } else if (step.await) await waitResponse(requestId(step.await))
    else if (step.cancel) write({ type: 'control_cancel_request', request_id: requestId(step.cancel) })
    else if (step.sleep !== undefined) await new Promise((r) => setTimeout(r, step.sleep))
    else if (step.stderr !== undefined) process.stderr.write(String(step.stderr) + '\n')
    else if (step.exit !== undefined) {
      return process.stdout.write('', () => process.exit(step.exit))
    } else throw new Error(`unknown step ${JSON.stringify(step)}`)
  }
  // Out of steps: stay alive until stdin EOF (close handler below).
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
    const rs = eofRejecters; eofRejecters = []
    if (rs.length) rs.forEach((r) => r())
    else process.stdout.write('', () => process.exit(0))
  })
}
