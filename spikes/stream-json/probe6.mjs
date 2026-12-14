// THROWAWAY SPIKE, round 6 (issue #7): change model, effort and permission mode on a live session.
//   turn 1  haiku / low / default: a short reply.
//   between turns: set_permission_mode acceptEdits, apply_flag_settings {effortLevel: 'medium'}, set_model sonnet;
//                  then set_permission_mode bypassPermissions (expected to be refused).
//   turn 2  Bash `echo $CLAUDE_EFFORT` (the effort Claude Code says is in force) and a reply; system/init shows model + mode.
//   turn 3  a longer reply; ~1.5 s in, all three changed back mid-turn (haiku / low / default).
//   turn 4  Bash `echo $CLAUDE_EFFORT` again, to see the mid-turn changes took.
// Prints every control response, every system frame, and reply text. Usage: node probe6.mjs. Log: logs/p6.jsonl.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const WORKDIR = path.resolve('sandbox')
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream('logs/p6.jsonl')
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
const CLAUDE = process.platform === 'win32' ? (where.find((p) => p.toLowerCase().endsWith('.exe')) ?? where[0]) : where[0]
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

const args = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', 'haiku', '--effort', 'low',
]
const child = spawn(CLAUDE, args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = (frame) => { log.write(JSON.stringify({ dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const user = (text, uuid) => { say('>>> SEND', uuid, JSON.stringify(text.slice(0, 80))); send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid, priority: 'next' }) }

let reqN = 0
const waiting = new Map()
const control = (request) => new Promise((resolve) => {
  const request_id = `p6-${++reqN}`
  waiting.set(request_id, { resolve, request, sent: Date.now() })
  say('>>> CONTROL', JSON.stringify(request))
  send({ type: 'control_request', request_id, request })
})
let sawSleep = false
let onResult = null
const nextResult = () => new Promise((r) => { onResult = r })

setTimeout(() => { say('TIMEOUT'); process.exit(1) }, 300_000)
child.stderr.on('data', (d) => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 200)) }
  log.write(JSON.stringify({ dir: 'in', t: Date.now() - t0, frame: m }) + '\n')
  if (m.type === 'control_response') {
    const w = waiting.get(m.response.request_id)
    say('<<< CONTROL RESPONSE', `(${w ? Date.now() - w.sent : '?'} ms)`, w?.request.subtype, JSON.stringify(m.response).slice(0, 400))
    waiting.delete(m.response.request_id)
    w?.resolve(m.response)
  } else if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') {
    say('can_use_tool', m.request.tool_name, JSON.stringify(m.request.input).slice(0, 80), '-> allow')
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } })
  } else if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'text') say('text', JSON.stringify(b.text.slice(0, 120)))
      if (b.type === 'tool_use') say('tool_use', b.name, JSON.stringify(b.input).slice(0, 100))
      if (b.type === 'tool_use' && /setTimeout/.test(JSON.stringify(b.input))) sawSleep = true
    }
    say('  message.model =', m.message.model)
  } else if (m.type === 'user') {
    for (const b of Array.isArray(m.message.content) ? m.message.content : []) if (b.type === 'tool_result') say('tool_result', JSON.stringify(b.content).slice(0, 160))
  } else if (m.type === 'system' && m.subtype === 'init') {
    say('INIT model =', m.model, 'permissionMode =', m.permissionMode, 'effort-ish keys:', Object.keys(m).filter((k) => /effort|think/i.test(k)).join(',') || '(none)')
  } else if (m.type === 'result') {
    say('RESULT', m.subtype, 'modelUsage:', Object.keys(m.modelUsage ?? {}).join(','))
    onResult?.(m)
  } else if (m.type === 'stream_event') {
    // not requested
  } else say('FRAME', JSON.stringify(m).slice(0, 400))
})

const init = await control({ subtype: 'initialize' })
say('initialize: current_permission_mode =', init.response?.response?.current_permission_mode)

const t1done = nextResult()
user('Reply with exactly: turn one done', 't1')
await t1done

await control({ subtype: 'set_permission_mode', mode: 'acceptEdits' })
await control({ subtype: 'apply_flag_settings', settings: { effortLevel: 'medium' } })
await control({ subtype: 'set_model', model: 'sonnet' })
await control({ subtype: 'set_permission_mode', mode: 'bypassPermissions' })

const t2done = nextResult()
user('Run this exact Bash command and reply with only its output: echo "effort=$CLAUDE_EFFORT"', 't2')
await t2done

// Mid-turn: the changes go out while the first Bash call sleeps; the second call, in the same turn, reads the effort.
const t3done = nextResult()
user('Run these two Bash commands one after the other, not in parallel: first `node -e "setTimeout(()=>{},6000)"`, then `echo "effort=$CLAUDE_EFFORT"`. Then reply with only the second one\'s output.', 't3')
await new Promise((r) => { const iv = setInterval(() => { if (sawSleep) { clearInterval(iv); r() } }, 50) })
await new Promise((r) => setTimeout(r, 1500))
say('--- mid-turn changes ---')
await Promise.all([
  control({ subtype: 'set_model', model: 'haiku' }),
  control({ subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } }),
  control({ subtype: 'set_permission_mode', mode: 'default' }),
])
await t3done

const t4done = nextResult()
user('Run this exact Bash command and reply with only its output: echo "effort=$CLAUDE_EFFORT"', 't4')
await t4done

child.stdin.end()
setTimeout(() => process.exit(0), 1500)
