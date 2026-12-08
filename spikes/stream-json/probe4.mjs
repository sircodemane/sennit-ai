// THROWAWAY SPIKE, round 4: what frames does loading a skill produce? Three turns, one at a time:
//   1. Claude loads a skill with its Skill tool.  2. The user types /probe-skill.  3. The user types /cost.
// Prints every `user` frame (the skill body and command output arrive as those). Needs
// sandbox/.claude/skills/probe-skill/SKILL.md. Usage: node probe4.mjs. Log: logs/p4-skill.jsonl.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const WORKDIR = path.resolve('sandbox')
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream('logs/p4-skill.jsonl')
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
const CLAUDE = process.platform === 'win32' ? (where.find((p) => p.toLowerCase().endsWith('.exe')) ?? where[0]) : where[0]
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

const child = spawn(CLAUDE, [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', 'haiku',
], { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = (frame) => { log.write(JSON.stringify({ dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const user = (text, uuid) => { say('>>> SEND', uuid, JSON.stringify(text)); send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid, priority: 'next' }) }

const turns = [
  ['t1', 'Use your Skill tool to load the skill named probe-skill, then follow it.'],
  ['t2', '/probe-skill'],
  ['t3', '/cost'],
]
let next = 0
const sendNext = () => {
  if (next >= turns.length) { child.stdin.end(); setTimeout(() => process.exit(0), 1500); return }
  const [id, text] = turns[next++]
  user(text, id)
}
setTimeout(() => { say('TIMEOUT'); process.exit(1) }, 150_000)

child.stderr.on('data', (d) => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 200)) }
  log.write(JSON.stringify({ dir: 'in', t: Date.now() - t0, frame: m }) + '\n')
  if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') {
    say('can_use_tool', m.request.tool_name, '-> allow')
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } })
  } else if (m.type === 'user') {
    const { message, ...rest } = m
    const content = typeof message?.content === 'string'
      ? JSON.stringify(message.content.slice(0, 300))
      : JSON.stringify(message?.content?.map((b) => ({ ...b, text: b.text?.slice(0, 300), content: typeof b.content === 'string' ? b.content.slice(0, 300) : b.content })))
    say('USER FRAME', JSON.stringify(rest), '\n      content:', content)
  } else if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'text') say('assistant text', JSON.stringify(b.text.slice(0, 160)))
      if (b.type === 'tool_use') say('tool_use', b.id, b.name, JSON.stringify(b.input))
    }
  } else if (m.type === 'system' && m.subtype !== 'init') say('system', m.subtype, JSON.stringify(m).slice(0, 300))
  else if (m.type === 'result') { say('RESULT', m.subtype, JSON.stringify(m.result ?? '').slice(0, 160)); sendNext() }
})
sendNext()
