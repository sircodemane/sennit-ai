// Stand-in for the Sennit server. Usage: node holder.mjs <none|child|self> <marker>
//   none:  no job of ours (control)
//   child: a kill-on-close job per spawned child, assigned right after spawn (child waits for "go")
//   self:  put this Node process in a kill-on-close job at start-up; children are born inside it (no race)
// Starts a Git Bash chain and a node chain whose middles exit, prints "READY <pid>", then idles until killed.
import { createKillOnCloseJob, assignPid, jobPids, inAnyJob } from './job.mjs'
import { BASH, spawn, waitLine } from './common.mjs'
import { execFileSync } from 'node:child_process'

const [mode, marker] = process.argv.slice(2)
const selfInJobAtStart = inAnyJob()
const jobs = []
if (mode === 'selflate') execFileSync('cmd', ['/c', 'ver']) // a spawn before self-assignment, as a running server would have done
if (mode === 'self' || mode === 'selflate') {
  const j = createKillOnCloseJob()
  assignPid(j, process.pid) // the handle stays open in this process; the OS closes it when we die
  jobs.push(j)
}
const chains = [
  [BASH, ['-c', `read x; sleep 300.${marker}1 </dev/null >/dev/null 2>&1 & bash -c 'sleep 300.${marker}2 </dev/null >/dev/null 2>&1 &'; echo GC; exit 0`]],
  [process.execPath, ['mid.mjs', marker]],
]
for (const [cmd, args] of chains) {
  const child = spawn(cmd, args, { stdio: 'pipe', windowsHide: true })
  if (mode === 'child') { const j = createKillOnCloseJob(); assignPid(j, child.pid); jobs.push(j) }
  const line = waitLine(child.stdout, /GC ?([\d ]*)\n/)
  child.stdin.write('go\n')
  await line
}
console.log(`READY ${process.pid} selfInJobAtStart=${selfInJobAtStart} jobPids=${JSON.stringify(jobs.map(jobPids))}`)
setInterval(() => {}, 1000)
