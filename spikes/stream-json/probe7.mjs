// THROWAWAY SPIKE, round 7: --include-partial-messages (issue #3, and #20's self-started turn).
// Usage: node probe7.mjs <plain|tool|subagent|interrupt|background>. Log: logs/p7-<scenario>.jsonl.
// Launch flags match Sennit's claudeArgs (server/claude/connection.ts) plus --include-partial-messages,
// with CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 as Sennit sets it.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const scenario = process.argv[2] ?? 'plain'
const WORKDIR = path.resolve('sandbox')
fs.mkdirSync('logs', { recursive: true })
const log = fs.createWriteStream(`logs/p7-${scenario}.jsonl`)
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
const CLAUDE = process.platform === 'win32' ? (where.find((p) => p.toLowerCase().endsWith('.exe')) ?? where[0]) : where[0]
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]
env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'

const args = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', 'sonnet', '--effort', 'low',
  '--include-partial-messages',
]
const child = spawn(CLAUDE, args, { cwd: WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = (frame) => { log.write(JSON.stringify({ dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const user = (text) => { say('>>> SEND', JSON.stringify(text.slice(0, 80))); send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid: 'u1', priority: 'next' }) }

const prompts = {
  plain: 'Explain in three short paragraphs what a hash map is. Include one small JavaScript code block and a small Markdown table comparing it with an array. No tools.',
  tool: 'First write one sentence saying you will check the folder. Then use your Bash tool to run `echo hi`. Then write two sentences about what it printed.',
  subagent: 'Use your Agent tool (subagent_type general-purpose) with the task: "Reply with a two-sentence description of what a linked list is. Use no tools." Then tell me in one sentence what it said.',
  interrupt: 'Write a long essay, at least 1500 words, on the history of the printing press. No tools.',
  background: 'Use your Agent tool with run_in_background: true (subagent_type general-purpose) and the task: "Run `echo done` with Bash, wait for nothing else, and report what it printed." Then immediately end your turn saying only "started".',
}

let results = 0
let interrupted = false
const maxResults = scenario === 'background' ? 2 : 1
const finish = (why) => { say('FINISH', why); child.stdin.end(); setTimeout(() => process.exit(0), 1500) }
setTimeout(() => { say('TIMEOUT'); finish('timeout') }, scenario === 'background' ? 300_000 : 180_000)

child.stderr.on('data', (d) => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 200)) }
  log.write(JSON.stringify({ dir: 'in', t: Date.now() - t0, frame: m }) + '\n')
  if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') {
    say('can_use_tool', m.request.tool_name, '-> allow')
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } })
  } else if (m.type === 'stream_event') {
    const e = m.event
    if (scenario === 'interrupt' && !interrupted && e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
      interrupted = true
      setTimeout(() => { say('>>> INTERRUPT'); send({ type: 'control_request', request_id: 'int-1', request: { subtype: 'interrupt' } }) }, 2500)
    }
    if (e?.type !== 'content_block_delta') say('stream', e?.type, m.parent_tool_use_id ? `parent=${m.parent_tool_use_id}` : '')
  } else if (m.type === 'result') {
    results++
    say('RESULT', m.subtype)
    if (results >= maxResults) finish('results')
  } else say('FRAME', m.type, m.subtype ?? '', m.type === 'system' ? (m.state ?? '') : '')
})
user(prompts[scenario])
