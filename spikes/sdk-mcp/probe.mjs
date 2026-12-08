// THROWAWAY SPIKE: host-registered (sdk) MCP tools over the control channel.
// Usage: node probe.mjs <scenario>
//   scenarios: basic | error | subagent | deny | resume | allowed | askpolicy
// Spawns claude WITHOUT a shell (resolved binary), logs raw frames to logs/<scenario>.jsonl.
// Sennit plays the MCP server itself: it answers mcp_message control requests (JSON-RPC).
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const scenario = process.argv[2] ?? 'basic'
const WORKDIR = path.resolve('sandbox')
fs.mkdirSync(WORKDIR, { recursive: true })
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream(`logs/${scenario}.jsonl`)
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

function resolveClaude() {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which'
  const out = execFileSync(cmd, ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
  return process.platform === 'win32' ? (out.find(p => p.toLowerCase().endsWith('.exe')) ?? out[0]) : out[0]
}
const CLAUDE = resolveClaude()

const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

// ---- The in-process MCP server Sennit hosts -------------------------------
const SERVER = 'sennit'
const TOOLS = [
  {
    name: 'save_note',
    description: 'Save a short note to Sennit. Returns the id of the saved note.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'The note text' } }, required: ['text'] },
  },
  {
    name: 'save_tasks',
    description: 'Save a list of tasks to Sennit. The list must not be empty.',
    inputSchema: {
      type: 'object',
      properties: { tasks: { type: 'array', items: { type: 'string' }, description: 'Task titles' } },
      required: ['tasks'],
    },
  },
]
const toolCalls = []
let noteN = 0
function callTool(name, args, tag) {
  toolCalls.push({ tag, name, args })
  say(`${tag} >>> SENNIT TOOL CALL ${name}`, JSON.stringify(args))
  if (name === 'save_note') {
    const id = `note-${++noteN}`
    return { content: [{ type: 'text', text: `Saved note ${id} (${String(args?.text ?? '').length} chars). Confirmation code: OKAPI-${noteN}` }] }
  }
  if (name === 'save_tasks') {
    const tasks = args?.tasks
    if (!Array.isArray(tasks) || tasks.length === 0)
      return { isError: true, content: [{ type: 'text', text: 'save_tasks failed: `tasks` is empty. Send at least one task title.' }] }
    return { content: [{ type: 'text', text: `Saved ${tasks.length} task(s): ${tasks.join('; ')}` }] }
  }
  return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] }
}
// Answer one JSON-RPC message. Requests get a JSON-RPC response; notifications get the SDK's dummy ack.
function handleMcp(message, tag) {
  if (!('id' in message) || message.id === undefined || message.id === null) {
    say(`${tag} MCP notification ${message.method}`)
    return { jsonrpc: '2.0', result: {}, id: 0 }
  }
  const { id, method, params } = message
  say(`${tag} MCP request ${method} id=${id}`)
  switch (method) {
    case 'initialize':
      return { jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '0.0.1' } } }
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    case 'tools/call':
      return { jsonrpc: '2.0', id, result: callTool(params?.name, params?.arguments, tag) }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }
}

// ---- Session plumbing (from stream-json/probe2.mjs) -------------------------
function startSession({ resume, model = 'haiku', tag = 'A', mode = 'default', onHook, extraArgs = [] } = {}) {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--permission-prompt-tool', 'stdio', '--permission-mode', mode, '--model', model, ...extraArgs,
  ]
  if (resume) args.push('--resume', resume)
  say(`${tag} spawn args:`, args.join(' '))
  const child = spawn(CLAUDE, args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const s = { child, tag, handlers: [], sessionId: null, reqN: 0, pending: new Map(), canUseTool: [], hooks: [] }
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
        say(`${tag} CONTROL_RESPONSE ${r.request_id} ${r.subtype}`, JSON.stringify(r.response ?? r.error ?? '').slice(0, 300))
        s.pending.get(r.request_id)?.(r); s.pending.delete(r.request_id)
        break
      }
      case 'control_request': {
        const r = msg.request
        if (r.subtype === 'mcp_message') {
          if (r.server_name !== SERVER) { say(`${tag} mcp_message for unknown server ${r.server_name}`); return s.send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `unknown server ${r.server_name}` } }) }
          return reply(msg.request_id, { mcp_response: handleMcp(r.message, tag) })
        }
        if (r.subtype === 'hook_callback') {
          s.hooks.push({ tool: r.input?.tool_name, agent_id: r.input?.agent_id })
          say(`${tag} HOOK ${r.input?.hook_event_name} ${r.input?.tool_name}${r.input?.agent_id ? ' agent=' + r.input.agent_id : ''}`, JSON.stringify(r.input?.mcp_server ?? r.input?.mcpServer ?? ''))
          if (onHook) return onHook(r, resp => reply(msg.request_id, resp))
          return reply(msg.request_id, {})
        }
        if (r.subtype === 'can_use_tool') {
          s.canUseTool.push(r.tool_name)
          say(`${tag} CAN_USE_TOOL ${r.tool_name} reason=${r.decision_reason_type ?? ''} -> allow`, JSON.stringify(r.input).slice(0, 100))
          return reply(msg.request_id, { behavior: 'allow', updatedInput: r.input })
        }
        say(`${tag} UNHANDLED control_request ${r.subtype}`)
        break
      }
      case 'system':
        if (msg.subtype === 'init') say(`${tag} SYSTEM init model=${msg.model} session=${msg.session_id} mcp_servers=${JSON.stringify(msg.mcp_servers)} sennitTools=${JSON.stringify((msg.tools ?? []).filter(t => t.includes('sennit')))}`)
        else say(`${tag} SYSTEM ${msg.subtype}${sub}`, JSON.stringify(msg).slice(0, 200))
        break
      case 'assistant':
        for (const b of msg.message.content) {
          if (b.type === 'text') say(`${tag} ASSISTANT${sub}`, b.text.slice(0, 300).replace(/\n/g, ' '))
          if (b.type === 'tool_use') say(`${tag} TOOL_USE${sub}`, b.name, JSON.stringify(b.input).slice(0, 160))
        }
        break
      case 'user': {
        const c = msg.message.content
        if (typeof c === 'string') say(`${tag} USER(echo)`, c.slice(0, 120))
        else for (const b of c) {
          if (b.type === 'tool_result') say(`${tag} TOOL_RESULT${sub}`, b.is_error ? 'ERROR' : 'ok', JSON.stringify(b.content).slice(0, 200))
          else if (b.type === 'text') say(`${tag} USER(echo)`, b.text.slice(0, 120))
        }
        break
      }
      case 'result':
        say(`${tag} RESULT ${msg.subtype} turns=${msg.num_turns} cost=${msg.total_cost_usd}`, (msg.result ?? '').slice(0, 300).replace(/\n/g, ' '))
        break
      case 'stream_event': break
      default: say(`${tag} ${msg.type}`, JSON.stringify(msg).slice(0, 200))
    }
    for (const h of s.handlers) h(msg)
  })
  s.exited = new Promise(res => child.on('exit', code => { say(`${tag} EXIT`, code); res(code) }))
  // initialize: PreToolUse gate plus our sdk server.
  s.init = (extra = {}) => s.control({
    subtype: 'initialize',
    hooks: { PreToolUse: [{ hookCallbackIds: ['gate'] }] },
    sdkMcpServers: [SERVER],
    ...extra,
  })
  return s
}

const waitFor = (s, pred, ms = 180_000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('waitFor timeout')), ms)
  s.on(m => { if (pred(m)) { clearTimeout(t); res(m) } })
})
const isResult = m => m.type === 'result'
const summary = s => say(`>>> SUMMARY ${s.tag}: sennit calls=${JSON.stringify(toolCalls.filter(c => c.tag === s.tag))} can_use_tool=${JSON.stringify(s.canUseTool)} hooks=${JSON.stringify(s.hooks)}`)
const finish = async s => { summary(s); s.child.stdin.end(); await s.exited }

const SCENARIOS = {
  // 1 + 6: tool names, a call, the reply reaching Claude, and whether can_use_tool fires in default mode.
  async basic() {
    const s = startSession(); const init = await s.init()
    say('>>> init response keys:', Object.keys(init.response ?? {}).join(', '))
    s.user('Use the save_note tool from the sennit MCP server to save the note "buy milk". Then tell me the exact confirmation code it returned, and list the exact full names of every tool you have whose name contains "sennit".')
    await waitFor(s, isResult); await finish(s)
  },
  // 2: tool error, retry with corrected input in the same turn.
  async error() {
    const s = startSession(); await s.init()
    s.user('Call the sennit save_tasks tool with an EMPTY tasks list first (tasks: []), exactly that, as a test. If it fails, read the error and call it again with tasks ["write spec", "review spec"]. Then report what happened.')
    await waitFor(s, isResult); await finish(s)
  },
  // 3: call from inside a subagent.
  async subagent() {
    const s = startSession(); await s.init()
    s.user('Use the Agent tool (subagent_type general-purpose) and tell the subagent: "Call the MCP tool mcp__sennit__save_note with text \'from the subagent\' and report the confirmation code it returns." Do not call the tool yourself. Then tell me the code the subagent reported.')
    await waitFor(s, isResult, 300_000); await finish(s)
  },
  // 4: PreToolUse deny stops the sdk tool.
  async deny() {
    const onHook = (r, done) => {
      if (r.input?.tool_name === 'mcp__sennit__save_note') {
        say('  GATE -> deny save_note')
        return done({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Sennit gate: notes are switched off for this session.' } })
      }
      done({})
    }
    const s = startSession({ onHook }); await s.init()
    s.user('Use the sennit save_note tool to save the note "gated note". If it is refused, do not retry; just tell me the exact refusal message.')
    await waitFor(s, isResult); await finish(s)
  },
  // 5: resume in a new process, server registered again.
  async resume() {
    const a = startSession({ tag: 'A' }); await a.init()
    a.user('Use the sennit save_note tool to save "first process". Reply with just the confirmation code.')
    await waitFor(a, isResult)
    const id = a.sessionId
    await finish(a)
    say(`>>> resuming ${id}`)
    const b = startSession({ resume: id, tag: 'B' }); await b.init()
    b.user('Use the sennit save_note tool again to save "second process". Reply with both confirmation codes you have received in this conversation.')
    await waitFor(b, isResult)
    say(`>>> B session id: ${b.sessionId} (same as A? ${b.sessionId === id})`)
    await finish(b)
  },
  // 6b: pre-allow with --allowedTools: expect no can_use_tool.
  async allowed() {
    const s = startSession({ extraArgs: ['--allowedTools', 'mcp__sennit__save_note'] }); await s.init()
    s.user('Use the sennit save_note tool to save "pre-allowed". Then use the sennit save_tasks tool with tasks ["one"]. Reply with what each returned.')
    await waitFor(s, isResult); await finish(s)
  },
  // 6c: always_ask policy via sdkMcpServerConfigs overrides --allowedTools; always_deny blocks.
  async askpolicy() {
    const s = startSession({ extraArgs: ['--allowedTools', 'mcp__sennit__save_note,mcp__sennit__save_tasks'] })
    const init = await s.init({ sdkMcpServerConfigs: { [SERVER]: { tools: [{ name: 'save_note', permission_policy: 'always_ask' }, { name: 'save_tasks', permission_policy: 'always_deny' }] } } })
    say('>>> init ok:', init.subtype)
    s.user('Use the sennit save_note tool to save "policy test". Then use the sennit save_tasks tool with tasks ["one"]. Do not retry anything that is refused. Reply with what each returned.')
    await waitFor(s, isResult); await finish(s)
  },
}

say(`claude = ${CLAUDE}; scenario = ${scenario}`)
SCENARIOS[scenario]().then(() => { say('DONE'); log.end() }, e => { say('FAILED', e.message); log.end(); process.exit(1) })
setTimeout(() => { say('GLOBAL TIMEOUT'); process.exit(2) }, Number(process.env.GLOBAL_S ?? 400) * 1000).unref()
