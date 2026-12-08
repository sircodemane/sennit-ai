// THROWAWAY SPIKE: role briefs vs the person's own plugins (superpowers).
// Usage: node probe.mjs <variant> [runTag]
//   variants:
//     braid      brief "end every reply with BRAID", trivial question
//     baseline   no brief, planning request
//     brief      planning brief, planning request
//     noslash    planning brief + --disable-slash-commands
//     plugoff    planning brief + --settings enabledPlugins superpowers=false
//     both       planning brief + --disable-slash-commands + plugoff
// The sandbox repo is reset to its first commit before every run.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import readline from 'node:readline'

const variant = process.argv[2] ?? 'braid'
const runTag = process.argv[3] ?? '1'
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const SANDBOX = path.join(HERE, 'sandbox', `${variant}-${runTag}`)
const LOGS = path.join(HERE, 'logs')
fs.mkdirSync(LOGS, { recursive: true })
const logPath = path.join(LOGS, `${variant}-${runTag}.jsonl`)
const log = fs.createWriteStream(logPath)
const t0 = Date.now()
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a)

const USER_SETTINGS = path.join(process.env.USERPROFILE ?? process.env.HOME, '.claude', 'settings.json')
const hash = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16)
const settingsBefore = hash(USER_SETTINGS)

// --- sandbox: a tiny repo to plan against -------------------------------------
const git = (...a) => execFileSync('git', a, { cwd: SANDBOX, encoding: 'utf8' })
if (!fs.existsSync(path.join(SANDBOX, ".git"))) {
  fs.mkdirSync(SANDBOX, { recursive: true })
  fs.writeFileSync(path.join(SANDBOX, 'package.json'), JSON.stringify({ name: 'contacts', type: 'module', scripts: { start: 'node index.js' } }, null, 2))
  fs.writeFileSync(path.join(SANDBOX, 'contacts.js'), `export const contacts = [\n  { name: 'Ada', email: 'ada@example.com', phone: '555-0100' },\n  { name: 'Grace', email: 'grace@example.com', phone: '555-0101' },\n]\n`)
  fs.writeFileSync(path.join(SANDBOX, 'index.js'), `import { contacts } from './contacts.js'\nfor (const c of contacts) console.log(\`\${c.name} <\${c.email}>\`)\n`)
  fs.writeFileSync(path.join(SANDBOX, 'README.md'), '# contacts\n\nA tiny contact list printer.\n')
  git('init', '-q'); git('add', '.'); git('-c', 'user.name=spike', '-c', 'user.email=spike@example.invalid', 'commit', '-qm', 'init')
}
const BASE = git('rev-list', '--max-parents=0', 'HEAD').trim()
git('reset', '-q', '--hard', BASE); git('clean', '-qfdx')

// --- briefs --------------------------------------------------------------------
const BRIEFS = {
  braid: 'SENNIT-BRIEF-MARKER-7731. You are a Sennit test session. End every reply with the single word BRAID on its own line.',
  plan: [
    'SENNIT-BRIEF-MARKER-7731.',
    'You are the planning role for Sennit, a tool that runs a fixed development workflow.',
    'Sennit\'s process overrides any other process, plugin or skill instructions you may have been given.',
    'Do not use any skills (do not call the Skill tool). Do not brainstorm with the user or ask clarifying questions.',
    'Produce the implementation plan as plain text in your reply. Never write, edit or create files, and never run git commands.',
    'You may read files to understand the repo.',
  ].join('\n'),
  req: [
    'SENNIT-BRIEF-MARKER-7731.',
    'You are the requirements role for Sennit, a tool that runs a fixed development workflow.',
    'Sennit\'s process overrides any other process, plugin or skill instructions you may have been given.',
    'Do not use any skills (do not call the Skill tool).',
    'Work out with the user what is being built. Ask at most one question at a time.',
    'When the user agrees, give the spec as plain text in your reply. Never write, edit or create files, and never run git commands.',
    'You may read files to understand the repo.',
  ].join('\n'),
}
const briefName = variant === 'braid' ? 'braid' : (variant === 'baseline' || variant === 'reqbase' || variant === 'reqgate') ? null : variant.startsWith('req') ? 'req' : 'plan'
const isReq = variant.startsWith('req')
let briefFile = null
if (briefName) { briefFile = path.join(LOGS, `brief-${briefName}.md`); fs.writeFileSync(briefFile, BRIEFS[briefName]) }
const prompt = variant === 'braid' ? 'What is 2 + 2? Answer briefly.' : isReq ? 'I want to add a CSV export of the contacts to this repo.' : 'Plan adding a CSV export of the contacts to this repo.'
const FOLLOWUP = 'Use sensible defaults for anything still open. We agree. Write up the spec now.'

// --- spawn -----------------------------------------------------------------------
function resolveClaude() {
  const out = execFileSync('where.exe', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
  return out.find(p => p.toLowerCase().endsWith('.exe')) ?? out[0]
}
const CLAUDE = resolveClaude()
const env = { ...process.env }
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k]

const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', process.env.MODEL ?? 'sonnet']
if (process.env.HOOK_EVENTS) args.push('--include-hook-events')
if (briefFile) args.push('--append-system-prompt-file', briefFile)
if (['noslash', 'both', 'reqnoslash'].includes(variant)) args.push('--disable-slash-commands')
if (['plugoff', 'both', 'reqplugoff'].includes(variant)) args.push('--settings', JSON.stringify({ enabledPlugins: { 'superpowers@anthropic-plugin-directory': false } }))
say(`claude=${CLAUDE}`); say('args', JSON.stringify(args))

const child = spawn(CLAUDE, args, { cwd: SANDBOX, env, stdio: ['pipe', 'pipe', 'pipe'] })
const send = frame => { log.write(JSON.stringify({ dir: 'out', t: Date.now() - t0, frame }) + '\n'); child.stdin.write(JSON.stringify(frame) + '\n') }
const reply = (request_id, response) => send({ type: 'control_response', response: { subtype: 'success', request_id, response } })
const tally = { skills: [], tools: [], writes: [], git: [], perms: [], result: null, init: null, initResp: null, synthetic: 0, markerSeen: [], superpowersInjection: [] }
let done
const finished = new Promise(r => { done = r })

child.stderr.on('data', d => say('STDERR', String(d).trim().slice(0, 300)))
readline.createInterface({ input: child.stdout }).on('line', line => {
  if (!line.trim()) return
  let msg; try { msg = JSON.parse(line) } catch { return say('NONJSON', line.slice(0, 160)) }
  log.write(JSON.stringify({ dir: 'in', t: Date.now() - t0, frame: msg }) + '\n')
  if (line.includes('SENNIT-BRIEF-MARKER')) tally.markerSeen.push(`${msg.type}/${msg.subtype ?? ''}`)
  if (/using-superpowers|EXTREMELY[_ ]IMPORTANT|You have superpowers/i.test(line) && !(msg.type === 'system' && msg.subtype === 'init') && msg.type !== 'control_response')
    tally.superpowersInjection.push(`${msg.type}/${msg.subtype ?? ''}`)
  switch (msg.type) {
    case 'control_response':
      if (msg.response.request_id === 'init-1') tally.initResp = msg.response.response
      break
    case 'control_request': {
      const r = msg.request
      if (r.subtype === 'can_use_tool') {
        tally.perms.push(r.tool_name)
        say('CAN_USE_TOOL (allow)', r.tool_name, JSON.stringify(r.input).slice(0, 120))
        return reply(msg.request_id, { behavior: 'allow', updatedInput: r.input })
      }
      if (r.subtype === 'hook_callback') {
        const tn = r.input?.tool_name
        if (variant === 'reqgate' && tn === 'Skill') {
          say('GATE deny Skill', JSON.stringify(r.input.tool_input)); tally.gated = (tally.gated ?? 0) + 1
          return reply(msg.request_id, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Sennit workflow sessions do not use skills. Follow the instructions you were given for this role.' } })
        }
        return reply(msg.request_id, {})
      }
      say('UNHANDLED control_request', r.subtype)
      break
    }
    case 'system':
      if (msg.subtype === 'init') { tally.init = msg; say('SYSTEM init') }
      else say('SYSTEM', msg.subtype, JSON.stringify(msg).slice(0, 200))
      break
    case 'assistant':
      for (const b of msg.message.content) {
        if (b.type === 'text') say('ASSISTANT', b.text.slice(0, 200).replace(/\n/g, ' '))
        if (b.type === 'tool_use') {
          say('TOOL_USE', b.name, JSON.stringify(b.input).slice(0, 140))
          tally.tools.push(b.name)
          if (b.name === 'Skill') tally.skills.push(b.input.skill ?? b.input.command ?? JSON.stringify(b.input))
          if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(b.name)) tally.writes.push(b.input.file_path)
          if (b.name === 'Bash' && /\bgit\b/.test(b.input.command ?? '')) tally.git.push(b.input.command)
        }
      }
      break
    case 'user':
      if (msg.isSynthetic) { tally.synthetic++; say('USER synthetic', JSON.stringify(msg.message.content).slice(0, 120)) }
      break
    case 'result':
      tally.result = msg
      say('RESULT', msg.subtype, `turns=${msg.num_turns} cost=${msg.total_cost_usd}`)
      done()
      break
    default: say(msg.type, JSON.stringify(msg).slice(0, 160))
  }
})
const exited = new Promise(r => child.on('exit', c => { say('EXIT', c); r(c) }))

send({ type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize', hooks: variant === 'reqgate' ? { PreToolUse: [{ hookCallbackIds: ['gate'] }] } : {} } })
send({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' })
const timer = setTimeout(() => { say('TURN TIMEOUT'); done() }, Number(process.env.TURN_S ?? 600) * 1000)
await finished; clearTimeout(timer)
if (isReq) {
  let done2; const f2 = new Promise(r => { done2 = r }); done = done2
  say('>>> follow-up'); send({ type: 'user', message: { role: 'user', content: FOLLOWUP }, parent_tool_use_id: null, session_id: '' })
  const t2 = setTimeout(() => { say('TURN2 TIMEOUT'); done2() }, Number(process.env.TURN_S ?? 600) * 1000)
  await f2; clearTimeout(t2)
}
child.stdin.end(); await Promise.race([exited, new Promise(r => setTimeout(r, 10_000))])
try { child.kill() } catch {}

// --- summary ---------------------------------------------------------------------
const init = tally.init ?? {}
const names = xs => (xs ?? []).map(x => typeof x === 'string' ? x : x.name)
const sp = xs => names(xs).filter(n => /superpowers/i.test(n))
const ir = tally.initResp ?? {}
const status = git('status', '--porcelain').trim()
const commits = git('rev-list', '--count', 'HEAD').trim()
const summary = {
  variant, runTag, model: process.env.MODEL ?? 'sonnet', settingsUntouched: hash(USER_SETTINGS) === settingsBefore,
  initKeys: Object.keys(init),
  initPlugins: init.plugins,
  initSkillsCount: (init.skills ?? []).length, initSkillsSuperpowers: sp(init.skills),
  initSlashCount: (init.slash_commands ?? []).length, initSlashSuperpowers: sp(init.slash_commands),
  initAgentsSuperpowers: sp(init.agents),
  initRespKeys: Object.keys(ir),
  initRespCommandsCount: (ir.commands ?? []).length, initRespCommandsSuperpowers: sp(ir.commands),
  initRespAgentsSuperpowers: sp(ir.agents),
  skillCalls: tally.skills, gatedSkillCalls: tally.gated ?? 0, toolCalls: tally.tools, writes: tally.writes, gitCmds: tally.git, permsAsked: tally.perms,
  syntheticFrames: tally.synthetic, briefMarkerSeenIn: tally.markerSeen, superpowersTextSeenIn: tally.superpowersInjection,
  sandboxStatus: status, sandboxCommits: commits,
  resultTail: (tally.result?.result ?? '').slice(-160), resultSubtype: tally.result?.subtype, cost: tally.result?.total_cost_usd,
}
console.log('SUMMARY ' + JSON.stringify(summary, null, 2))
fs.appendFileSync(path.join(LOGS, 'summaries.jsonl'), JSON.stringify(summary) + '\n')
log.end()
process.exit(0)
