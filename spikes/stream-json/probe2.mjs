// THROWAWAY SPIKE, round 2: interrupt, mid-turn messages, resume, set_model, notices.
// Usage: node probe2.mjs <scenario>
//   scenarios: interrupt | midturn | resume | model | notices
// Spawns claude WITHOUT a shell (resolved binary), logs raw frames to logs/p2-<scenario>.jsonl.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const scenario = process.argv[2] ?? 'interrupt'
const WORKDIR = path.resolve('sandbox')
fs.mkdirSync(WORKDIR, { recursive: true })
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream(`logs/p2-${scenario}.jsonl`)
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

// Resolve the binary per platform rather than going through a shell.
function resolveClaude() {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which'
  const out = execFileSync(cmd, ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
  return process.platform === 'win32' ? (out.find(p => p.toLowerCase().endsWith('.exe')) ?? out[0]) : out[0]
}
const CLAUDE = resolveClaude()

const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]
if (process.env.SPIKE_STATE) env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'

function startSession({ resume, model = 'haiku', tag = 'A', mode = 'default', onHook } = {}) {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--permission-prompt-tool', 'stdio', '--permission-mode', mode, '--model', model,
  ]
  if (resume) args.push('--resume', resume)
  const child = spawn(CLAUDE, args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const s = { child, tag, handlers: [], sessionId: null, reqN: 0, pending: new Map() }
  s.send = frame => { log.write(JSON.stringify({ tag, dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
  s.on = fn => s.handlers.push(fn)
  s.control = request => new Promise(res => {
    const request_id = `${tag}-req-${++s.reqN}`
    s.pending.set(request_id, res)
    s.send({ type: 'control_request', request_id, request })
  })
  s.user = (text, extra = {}) => s.send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', ...extra })
  const reply = (request_id, response) => s.send({ type: 'control_response', response: { subtype: 'success', request_id, response } })
  child.stderr.on('data', d => say(`${tag} STDERR`, String(d).trim().slice(0, 300)))
  readline.createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { return say(`${tag} NONJSON`, line.slice(0, 160)) }
    log.write(JSON.stringify({ tag, dir: 'in', t: Date.now() - t0, frame: msg }) + '\n')
    if (msg.session_id) s.sessionId = msg.session_id
    const sub = msg.parent_tool_use_id ? ' [sub]' : ''
    switch (msg.type) {
      case 'control_response': {
        const r = msg.response
        say(`${tag} CONTROL_RESPONSE ${r.request_id} ${r.subtype}`, JSON.stringify(r.response ?? r.error ?? '').slice(0, 200))
        s.pending.get(r.request_id)?.(r); s.pending.delete(r.request_id)
        break
      }
      case 'control_request': {
        const r = msg.request
        if (r.subtype === 'hook_callback') { if (onHook) return onHook(r, resp => reply(msg.request_id, resp)); return reply(msg.request_id, {}) }
        if (r.subtype === 'can_use_tool') {
          const delay = Number(process.env.CAN_DELAY_S ?? 0)
          say(`${tag} CAN_USE_TOOL ${r.tool_name} -> allow in ${delay}s`, JSON.stringify(r.input).slice(0, 100))
          return void setTimeout(() => { say(`${tag} answering can_use_tool now`); reply(msg.request_id, { behavior: 'allow', updatedInput: r.input }) }, delay * 1000)
        }
        say(`${tag} UNHANDLED control_request ${r.subtype}`)
        break
      }
      case 'system':
        if (msg.subtype === 'init') say(`${tag} SYSTEM init model=${msg.model} session=${msg.session_id} caps=${(msg.capabilities ?? []).length}`)
        else say(`${tag} SYSTEM ${msg.subtype}${sub}`, JSON.stringify(msg).slice(0, 260))
        break
      case 'assistant':
        for (const b of msg.message.content) {
          if (b.type === 'text') say(`${tag} ASSISTANT${sub}`, b.text.slice(0, 200).replace(/\n/g, ' '))
          if (b.type === 'tool_use') say(`${tag} TOOL_USE${sub}`, b.name, JSON.stringify(b.input).slice(0, 100))
        }
        break
      case 'user': {
        const c = msg.message.content
        if (typeof c === 'string') say(`${tag} USER(echo)`, c.slice(0, 120), msg.isReplay ? '(replay)' : '')
        else for (const b of c) {
          if (b.type === 'tool_result') say(`${tag} TOOL_RESULT${sub}`, b.is_error ? 'ERROR' : 'ok', JSON.stringify(b.content).slice(0, 120))
          else if (b.type === 'text') say(`${tag} USER(echo)`, b.text.slice(0, 120), msg.isReplay ? '(replay)' : '')
        }
        break
      }
      case 'result':
        say(`${tag} RESULT ${msg.subtype} turns=${msg.num_turns}`, (msg.result ?? '').slice(0, 160).replace(/\n/g, ' '))
        break
      default: say(`${tag} ${msg.type}`, JSON.stringify(msg).slice(0, 200))
    }
    for (const h of s.handlers) h(msg)
  })
  s.exited = new Promise(res => child.on('exit', code => { say(`${tag} EXIT`, code); res(code) }))
  s.init = (matcher = {}) => s.control({ subtype: 'initialize', hooks: { PreToolUse: [{ hookCallbackIds: ['gate'], ...matcher }] } })
  return s
}

const waitFor = (s, pred, ms = 120_000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('waitFor timeout')), ms)
  s.on(m => { if (pred(m)) { clearTimeout(t); res(m) } })
})
const isResult = m => m.type === 'result'
const isToolUse = name => m => m.type === 'assistant' && m.message.content.some(b => b.type === 'tool_use' && b.name === name)

const SCENARIOS = {
  // 1. Interrupt a running turn mid-tool, then check the session takes a new message.
  async interrupt() {
    const s = startSession(); await s.init()
    s.user('Run this exact Bash command and then tell me it finished: sleep 30')
    await waitFor(s, isToolUse('Bash'))
    await new Promise(r => setTimeout(r, 3000))
    say('>>> sending interrupt')
    await s.control({ subtype: 'interrupt' })
    await waitFor(s, isResult)
    say('>>> follow-up after interrupt')
    s.user('Reply with exactly: still alive')
    await waitFor(s, isResult)
    s.child.stdin.end(); await s.exited
  },
  // 2. Send messages while a turn is running, with each priority.
  async midturn() {
    const s = startSession(); await s.init()
    s.user('Run this exact Bash command: sleep 15. Then run: echo second-step. Then summarise everything I have said to you.')
    await waitFor(s, isToolUse('Bash'))
    say('>>> mid-turn message, priority now')
    s.user('Also mention the word PINEAPPLE in your summary.', { priority: 'now', uuid: crypto.randomUUID() })
    await new Promise(r => setTimeout(r, 1000))
    say('>>> mid-turn message, priority later')
    s.user('After that, reply with exactly: LATER-ACK', { priority: 'later', uuid: crypto.randomUUID() })
    await waitFor(s, isResult)
    say('>>> first result arrived; waiting for a possible second turn')
    await waitFor(s, isResult, 60_000).catch(e => say('no second result', e.message))
    s.child.stdin.end(); await s.exited
  },
  // 2b. Mid-turn message with priority 'next': folded into the running turn?
  async next() {
    const s = startSession(); await s.init()
    s.user('Run these Bash commands one at a time, each as its own tool call: `ping -n 6 127.0.0.1 > NUL || ping -c 6 127.0.0.1 > /dev/null`, then `echo step-two`, then `echo step-three`. Then reply with a one-line summary.')
    await waitFor(s, isToolUse('Bash'))
    say('>>> mid-turn message, priority next')
    s.user('Also add a fourth command: echo MANGO. Include MANGO in the summary.', { priority: 'next', uuid: crypto.randomUUID() })
    await waitFor(s, isResult)
    await waitFor(s, isResult, 20_000).catch(() => say('no second result (folded into one turn)'))
    s.child.stdin.end(); await s.exited
  },
  // 2c. Gate "ask" in auto mode: does it reach us as can_use_tool, or does the classifier take it?
  async gateauto() {
    const onHook = (r, done) => {
      const cmd = r.input?.tool_input?.command ?? ''
      if (/echo gated/.test(cmd)) { say('  GATE -> ask'); return done({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sennit gate: needs approval.' } }) }
      done({})
    }
    const s = startSession({ mode: 'auto', onHook }); await s.init()
    s.user('Run this exact Bash command and report its output: echo gated-hello')
    await waitFor(s, isResult, 3_600_000); s.child.stdin.end(); await s.exited
  },
  // 2d. Hold the PreToolUse reply while "the user decides" (HOLD_S seconds), then allow.
  //     MATCHER env: 'none' = defaults, 'block' = timeout 600 + onFailure block, 'short' = timeout 10 + onFailure block (expect a block).
  async hold() {
    const holdS = Number(process.env.HOLD_S ?? 70)
    const onHook = (r, done) => {
      const cmd = r.input?.tool_input?.command ?? ''
      if (/echo held/.test(cmd)) { say(`  GATE -> holding ${holdS}s`); return setTimeout(() => { say('  GATE -> allow (late)'); done({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }) }, holdS * 1000) }
      done({})
    }
    const m = { none: {}, block: { timeout: 600, onFailure: 'block' }, short: { timeout: 10, onFailure: 'block' } }[process.env.MATCHER ?? 'none']
    const s = startSession({ mode: 'auto', onHook }); const init = await s.init(m)
    say('>>> hook_on_failure_supported =', init.response?.hook_on_failure_supported, 'hooks_applied =', init.response?.hooks_applied)
    s.user('Run this exact Bash command and report its output: echo held-hello')
    await waitFor(s, isResult, 200_000); s.child.stdin.end(); await s.exited
  },
  // 3. Resume: does a new process remember, and does it replay history to us?
  async resume() {
    const a = startSession({ tag: 'A' }); await a.init()
    a.user('Remember the code word KUMQUAT-77. Reply with exactly: noted')
    await waitFor(a, isResult)
    const id = a.sessionId
    a.child.stdin.end(); await a.exited
    say(`>>> resuming ${id}`)
    const b = startSession({ resume: id, tag: 'B' }); await b.init()
    b.user('What was the code word? Reply with only the word.')
    await waitFor(b, isResult)
    say(`>>> B session id: ${b.sessionId} (same as A? ${b.sessionId === id})`)
    b.child.stdin.end(); await b.exited
    const proj = fs.readdirSync(path.join(process.env.USERPROFILE ?? process.env.HOME, '.claude', 'projects')).filter(d => d.includes('stream-json-sandbox'))
    say('>>> transcript folders:', proj)
  },
  // 4. Switch model mid-session, list models.
  async model() {
    const s = startSession(); await s.init()
    const lm = await s.control({ subtype: 'list_models' })
    say('>>> list_models:', JSON.stringify(lm.response ?? lm).slice(0, 600))
    s.user('Reply with exactly: one'); await waitFor(s, isResult)
    await s.control({ subtype: 'set_model', model: 'sonnet' })
    s.user('Reply with exactly: two'); await waitFor(s, isResult)
    s.child.stdin.end(); await s.exited
  },
  // 5. Notices: idle for a while after init and record every system frame and stderr line.
  async notices() {
    const s = startSession(); const init = await s.init()
    say('>>> init response keys:', Object.keys(init.response ?? {}).join(', '))
    s.user('Reply with exactly: ok'); await waitFor(s, isResult)
    say('>>> idling 20s to catch late notices'); await new Promise(r => setTimeout(r, 20_000))
    s.child.stdin.end(); await s.exited
  },
}

say(`claude = ${CLAUDE}; scenario = ${scenario}`)
SCENARIOS[scenario]().then(() => { say('DONE'); log.end() }, e => { say('FAILED', e.message); log.end(); process.exit(1) })
setTimeout(() => { say('GLOBAL TIMEOUT'); process.exit(2) }, Number(process.env.GLOBAL_S ?? 300) * 1000).unref()
