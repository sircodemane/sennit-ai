// Check 1: child + grandchildren (whose parent already exited) die when the job handle closes.
// Usage: node test1.mjs [job|nojob]
import { createKillOnCloseJob, assignPid, jobPids, closeJob, inAnyJob, koffiVersion, sizes } from './job.mjs'
import { BASH, alive, kill, waitLine, sleep, spawn, findByCmd } from './common.mjs'

const useJob = process.argv[2] !== 'nojob'
const selfJob = process.argv.includes('self') ? createKillOnCloseJob() : null // layer 2: Node itself in a kill-on-close job
if (selfJob) assignPid(selfJob, process.pid)
console.log(`node ${process.version}, koffi ${koffiVersion}, struct sizes ${JSON.stringify(sizes)}, self in a job: ${inAnyJob()}, mode: ${useJob ? "job" : "nojob"}${selfJob ? " + self job" : ""}`)

const tag = String(Date.now() % 100000).padStart(5, '0')
// Unique sleep lengths so the sleeps can be found by command line (MSYS exec gives a nohup'd sleep a new Windows PID).
const BASH_GO = `read x; sleep 300.${tag}1 </dev/null >/dev/null 2>&1 & `
  + `bash -c 'sleep 300.${tag}2 </dev/null >/dev/null 2>&1 &'; `
  + `bash -c 'nohup sleep 300.${tag}3 </dev/null >/dev/null 2>&1 & disown'; `
  + 'sleep 0.5; echo GC; exit 0'

const scenarios = [
  { name: 'node -> node grandchildren (detached + plain)', cmd: process.execPath, args: ['mid.mjs'] },
  { name: 'git bash -> {sleep &, bash -> sleep &, bash -> nohup sleep & disown}', cmd: BASH, args: ['-c', BASH_GO] },
]

const results = []
for (const s of scenarios) {
  const child = spawn(s.cmd, s.args, { stdio: 'pipe', windowsHide: true })
  const exited = new Promise((r) => child.on('exit', r))
  let job
  if (useJob) {
    job = createKillOnCloseJob()
    assignPid(job, child.pid)
  }
  const childInJob = inAnyJob(child.pid)
  const line = waitLine(child.stdout, /GC ?([\d ]*)\n/)
  child.stdin.write('go\n')
  const m = await line
  const gcs = s.cmd === BASH ? findByCmd(`300.${tag}`) : m[1].trim().split(/\s+/).map(Number)
  await exited
  await sleep(300)
  const before = gcs.map((p) => [p, alive(p)])
  const inJob = job ? jobPids(job) : []
  if (job) closeJob(job)
  await sleep(1000)
  const after = gcs.map((p) => [p, alive(p)])
  const r = { scenario: s.name, childPid: child.pid, childInAnyJob: childInJob, middleExited: alive(child.pid) === null, grandchildrenBefore: before, jobPidsBeforeClose: inJob, grandchildrenAfterClose: after }
  results.push(r)
  console.log(JSON.stringify(r))
  for (const [p, name] of after) if (name) kill(p) // clean up survivors
}
if (findByCmd(`300.${tag}`).length) console.log('WARNING: leftover sleeps', findByCmd(`300.${tag}`))
const ok = results.every((r) => r.grandchildrenAfterClose.every(([, n]) => n === null))
console.log(useJob ? (ok ? 'PASS: all grandchildren gone after closing the job' : 'FAIL: survivors (cleaned up)') : (ok ? 'control: nothing survived?!' : 'control: survivors without a job, as expected (cleaned up)'))
