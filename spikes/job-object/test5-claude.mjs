// Check 5: a real claude.exe starts a background sleep through its Bash tool, exits; closing the job kills the sleep.
import { execFileSync } from 'node:child_process'
import { createKillOnCloseJob, assignPid, jobPids, closeJob } from './job.mjs'
import { spawn, sleep, findByCmd, kill } from './common.mjs'

const claude = execFileSync('where.exe', ['claude.exe'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()
const marker = `300.${Date.now() % 100000}9`
const prompt = `Use the Bash tool once to run exactly this command: nohup sleep ${marker} >/dev/null 2>&1 &   Then reply "done" and finish. Do nothing else.`
const args = ['-p', prompt, '--permission-mode', 'acceptEdits', '--model', 'haiku', '--allowedTools', 'Bash']
console.log(`claude: ${claude}\nmarker: sleep ${marker}`)
const job = createKillOnCloseJob()
const child = spawn(claude, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true })
assignPid(job, child.pid)
let out = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { out += d })
const code = await new Promise((r) => child.on('exit', r))
await sleep(1000)
const before = findByCmd(marker)
const inJob = jobPids(job)
closeJob(job)
await sleep(1500)
const after = findByCmd(marker)
after.forEach(kill)
console.log(JSON.stringify({ claudeExit: code, claudeOutput: out.trim().slice(-300), sleepAliveAfterClaudeExited: before, jobPidsBeforeClose: inJob, sleepAliveAfterJobClose: after }))
console.log(before.length && !after.length ? 'PASS' : before.length ? 'FAIL: sleep survived the job (cleaned up)' : 'INCONCLUSIVE: no sleep was running after claude exited')
