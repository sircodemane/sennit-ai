// THROWAWAY SPIKE, round 5: prompt suggestions and thinking text. Runs one session per variant, two turns each:
//   1. a small puzzle plus a file read (so there is thinking between tool calls)  2. a short follow-up.
// Variants: `plain` (Sennit's flags today), `summaries` (+ --settings showThinkingSummaries), both with
// --prompt-suggestions. Prints thinking blocks (length, empty or not) and every non-assistant frame that
// isn't routine. Usage: node probe5.mjs [plain|summaries]. Log: logs/p5-<variant>.jsonl.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const variant = process.argv[2] ?? 'plain'
const WORKDIR = path.resolve('sandbox')
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream(`logs/p5-${variant}.jsonl`)
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
const CLAUDE = process.platform === 'win32' ? (where.find((p) => p.toLowerCase().endsWith('.exe')) ?? where[0]) : where[0]
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

const args = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', 'sonnet', '--effort', 'medium',
  '--prompt-suggestions',
]
if (variant === 'summaries') args.push('--settings', JSON.stringify({ showThinkingSummaries: true }))
const child = spawn(CLAUDE, args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = (frame) => { log.write(JSON.stringify({ dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const user = (text, uuid) => { say('>>> SEND', uuid, JSON.stringify(text)); send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid, priority: 'next' }) }

const turns = [
  ['t1', 'List the files in this folder with your Glob tool, then tell me: a bat and ball cost $1.10 total and the bat costs $1 more than the ball. What does the ball cost? Think it through.'],
  ['t2', 'Thanks. Now in one sentence, which of those files looks most interesting?'],
]
let next = 0
let afterResult = null
const sendNext = () => {
  if (next >= turns.length) { child.stdin.end(); setTimeout(() => process.exit(0), 1500); return }
  const [id, text] = turns[next++]
  user(text, id)
}
setTimeout(() => { say('TIMEOUT'); process.exit(1) }, 240_000)

child.stderr.on('data', (d) => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 200)) }
  log.write(JSON.stringify({ dir: 'in', t: Date.now() - t0, frame: m }) + '\n')
  if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') {
    say('can_use_tool', m.request.tool_name, '-> allow')
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } })
  } else if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'thinking') say(`THINKING len=${(b.thinking ?? '').length} sig=${b.signature ? 'yes' : 'no'}`, JSON.stringify((b.thinking ?? '').slice(0, 120)))
      if (b.type === 'redacted_thinking') say('REDACTED_THINKING')
      if (b.type === 'text') say('text', JSON.stringify(b.text.slice(0, 100)))
      if (b.type === 'tool_use') say('tool_use', b.name)
    }
  } else if (m.type === 'user' || m.type === 'stream_event') {
    // routine
  } else if (m.type === 'system' && m.subtype === 'init') {
    say('init keys', Object.keys(m).join(','))
  } else if (m.type === 'result') {
    say('RESULT', m.subtype)
    // Suggestions come after the turn; wait a while before sending the next turn so we see them.
    clearTimeout(afterResult)
    afterResult = setTimeout(sendNext, 20_000)
  } else say('FRAME', JSON.stringify(m).slice(0, 400))
})
sendNext()
