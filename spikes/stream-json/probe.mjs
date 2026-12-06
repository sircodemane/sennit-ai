// THROWAWAY SPIKE: drive a headless `claude -p` session over stream-json + the SDK control protocol.
// Usage: node probe.mjs <scenario> [permission-mode]
//   scenarios: ask | subagent | permission | gate
// Writes every raw frame to logs/<scenario>-<mode>.jsonl and prints a short trace.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const scenario = process.argv[2] ?? 'ask'
const mode = process.argv[3] ?? 'default'
const WORKDIR = path.resolve('sandbox')
fs.mkdirSync(WORKDIR, { recursive: true })
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream(`logs/${scenario}-${mode}.jsonl`)

const PROMPTS = {
  ask: 'Use the AskUserQuestion tool to ask me one multiple-choice question: which colour I prefer, with options Red, Green and Blue. After I answer, reply with one sentence naming my choice. Do nothing else.',
  subagent: 'Use the Agent tool with subagent_type "general-purpose" to have a subagent list the files in the current folder with the Bash tool (command: ls -la) and report the count. Then tell me the count in one sentence.',
  permission: 'Run this exact Bash command and show me its output: echo spike-permission > note.txt && type note.txt',
  gateask: 'Run this exact Bash command and report its output: echo gated-hello',
  gate: 'Run these two Bash commands one at a time and report each result: first `git --version`, then `echo hello`.',
}

const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

const args = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio',
  '--permission-mode', mode,
  '--model', 'haiku',
]
const child = spawn('claude', args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' }) // spike only: fixed args
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)
const send = frame => { log.write(JSON.stringify({ dir: 'out', frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
child.stderr.on('data', d => say('STDERR', String(d).trim()))

// 1. Handshake: register hook callbacks (PreToolUse sees every call; Stop/SubagentStop for status).
send({
  type: 'control_request', request_id: 'init-1',
  request: {
    subtype: 'initialize',
    hooks: {
      PreToolUse: [{ hookCallbackIds: ['gate-pretool'] }],
      SubagentStop: [{ hookCallbackIds: ['status-subagentstop'] }],
      Stop: [{ hookCallbackIds: ['status-stop'] }],
    },
  },
})

const reply = (request_id, response) => send({ type: 'control_response', response: { subtype: 'success', request_id, response } })

function onControlRequest(msg) {
  const r = msg.request
  if (r.subtype === 'hook_callback') {
    const ev = r.input?.hook_event_name
    say(`HOOK ${ev}`, r.input?.tool_name ?? '', JSON.stringify(r.input?.tool_input ?? '').slice(0, 80), r.input?.agent_id ? `(agent ${r.input.agent_id})` : '')
    // "Ask first" gate: force a permission prompt for `echo`, which settings already allow.
    if (scenario === 'gateask' && ev === 'PreToolUse' && r.input?.tool_name === 'Bash' && /^\s*echo\b/.test(r.input?.tool_input?.command ?? '')) {
      say('  GATE -> ask for echo')
      return reply(msg.request_id, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Dashboard gate: echo needs approval.' } })
    }
    // The dashboard gate: block `git ...` even if settings or the mode would allow it.
    if (scenario === 'gate' && ev === 'PreToolUse' && r.input?.tool_name === 'Bash' && /^\s*git\b/.test(r.input?.tool_input?.command ?? '')) {
      say('  GATE -> deny git')
      return reply(msg.request_id, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Blocked by dashboard gate: git commands are off for this session.' } })
    }
    return reply(msg.request_id, {})
  }
  if (r.subtype === 'can_use_tool') {
    say(`CAN_USE_TOOL ${r.tool_name}`, JSON.stringify(r.input).slice(0, 120), r.decision_reason_type ? `reason=${r.decision_reason_type}` : '')
    if (r.tool_name === 'AskUserQuestion') {
      const q = r.input.questions[0]
      const pick = q.options[2]?.label ?? q.options[0].label
      say(`  ANSWER "${q.question}" -> ${pick}`)
      return reply(msg.request_id, { behavior: 'allow', updatedInput: { ...r.input, answers: { [q.question]: pick } } })
    }
    if (scenario === 'permission') {
      say('  PERMISSION -> deny (testing a denial)')
      return reply(msg.request_id, { behavior: 'deny', message: 'The user denied this in the dashboard.' })
    }
    return reply(msg.request_id, { behavior: 'allow', updatedInput: r.input })
  }
  say('UNHANDLED control_request', r.subtype)
}

let prompted = false
readline.createInterface({ input: child.stdout }).on('line', line => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 120)) }
  log.write(JSON.stringify({ dir: 'in', frame: msg }) + '\n')
  const sub = msg.parent_tool_use_id ? ` [sub of ${msg.parent_tool_use_id.slice(-6)}]` : ''
  switch (msg.type) {
    case 'control_response':
      if (msg.response?.request_id === 'init-1') {
        say('INIT', msg.response.subtype, msg.response.error ?? `commands=${msg.response.response?.commands?.length}`)
        if (!prompted) { prompted = true; send({ type: 'user', message: { role: 'user', content: PROMPTS[scenario] }, parent_tool_use_id: null, session_id: '' }) }
      }
      break
    case 'control_request': onControlRequest(msg); break
    case 'system': say(`SYSTEM ${msg.subtype}${sub}`, msg.subtype === 'init' ? `mode=${msg.permissionMode} model=${msg.model}` : JSON.stringify(msg).slice(0, 160)); break
    case 'assistant':
      for (const b of msg.message.content) {
        if (b.type === 'text') say(`ASSISTANT${sub}`, b.text.slice(0, 160).replace(/\n/g, ' '))
        if (b.type === 'tool_use') say(`TOOL_USE${sub}`, b.name, b.id.slice(-6), JSON.stringify(b.input).slice(0, 100))
      }
      break
    case 'user':
      for (const b of Array.isArray(msg.message.content) ? msg.message.content : []) {
        if (b.type === 'tool_result') say(`TOOL_RESULT${sub}`, b.tool_use_id.slice(-6), b.is_error ? 'ERROR' : 'ok', JSON.stringify(b.content).slice(0, 120))
      }
      break
    case 'result':
      say('RESULT', msg.subtype, `turns=${msg.num_turns}`, (msg.result ?? '').slice(0, 160).replace(/\n/g, ' '))
      child.stdin.end()
      break
    default: say(msg.type, JSON.stringify(msg).slice(0, 160))
  }
})

child.on('exit', code => { say('EXIT', code); log.end() })
setTimeout(() => { say('TIMEOUT'); child.kill() }, 180_000).unref()
