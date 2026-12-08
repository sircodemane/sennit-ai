// THROWAWAY SPIKE, round 3: "Interrupt and send" as Sennit now does it — an interrupt control_request, then at once
// a priority:"now" user message — while a foreground command is running. Does the command die, and does the message
// run as the next turn? Usage: node probe3.mjs. Logs raw frames to logs/p3-interrupt-send.jsonl.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const WORKDIR = path.resolve('sandbox')
fs.mkdirSync(WORKDIR, { recursive: true })
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream('logs/p3-interrupt-send.jsonl')
const t0 = Date.now()
const ms = () => Date.now() - t0
const say = (...a) => console.log(`[${(ms() / 1000).toFixed(1)}s]`, ...a)

const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
const CLAUDE = process.platform === 'win32' ? (where.find((p) => p.toLowerCase().endsWith('.exe')) ?? where[0]) : where[0]
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]
env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'

const child = spawn(CLAUDE, [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', 'haiku',
], { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = (frame) => { log.write(JSON.stringify({ dir: 'out', t: ms(), frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const user = (text, uuid, priority) => send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid, priority })

const COMMAND = process.platform === 'win32' ? 'ping -n 26 127.0.0.1' : 'sleep 25'
let toolStartedAt, interruptAt, toolResultAt
const results = []
setTimeout(() => { say('TIMEOUT'); finish() }, 90_000)

child.stderr.on('data', (d) => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  log.write(JSON.stringify({ dir: 'in', t: ms(), frame: m }) + '\n')
  if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') {
    say('can_use_tool', m.request.tool_name, '-> allow')
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } })
    if (m.request.tool_name === 'Bash' && !toolStartedAt) {
      toolStartedAt = ms()
      setTimeout(() => {
        interruptAt = ms()
        say('>>> interrupt, then a now message')
        send({ type: 'control_request', request_id: 'p3-int', request: { subtype: 'interrupt' } })
        user('Reply with the single word PINEAPPLE and nothing else.', 'm2', 'now')
      }, 2500)
    }
  } else if (m.type === 'control_response') say('control_response', m.response.request_id, JSON.stringify(m.response.response ?? m.response.error ?? ''))
  else if (m.type === 'system' && m.subtype === 'session_state_changed') say('state', m.state)
  else if (m.type === 'command_lifecycle') say('lifecycle', m.command_uuid, m.state)
  else if (m.type === 'user' && Array.isArray(m.message?.content)) {
    for (const b of m.message.content) if (b.type === 'tool_result') {
      toolResultAt ??= ms()
      say('tool_result', JSON.stringify(b.content).slice(0, 160))
    }
  } else if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'text') say('assistant', b.text.slice(0, 120))
      if (b.type === 'tool_use') say('tool_use', b.name, JSON.stringify(b.input).slice(0, 100))
    }
  } else if (m.type === 'result') {
    results.push({ subtype: m.subtype, result: m.result })
    say('RESULT', m.subtype, JSON.stringify(m.result ?? '').slice(0, 80))
    if (results.length === 2) finish()
  }
})

function finish() {
  say('SUMMARY', JSON.stringify({
    command: COMMAND, toolStartedAt, interruptAt, toolResultAt,
    toolResultAfterInterruptMs: toolResultAt && interruptAt ? toolResultAt - interruptAt : null, results,
  }))
  child.stdin.end()
  setTimeout(() => process.exit(0), 1500)
}

user(`Run this exact Bash command in the foreground (not in the background), then tell me it finished: ${COMMAND}`, 'm1', 'next')
