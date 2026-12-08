// Check 2: the window between spawn() and AssignProcessToJobObject.
// The child starts its grandchild at once (no handshake). We wait D ms before assigning, then close the job.
import { createKillOnCloseJob, assignPid, closeJob, inAnyJob } from './job.mjs'
import { BASH, sleep, spawn, findByCmd, kill } from './common.mjs'

const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end); }
const tag = String(Date.now() % 100000).padStart(5, '0')
const delays = [0, 1, 5, 20, 50, 200]
const REPS = 4
console.log(`self in a job: ${inAnyJob()}`)

const rows = []
for (const kind of ['bash', 'node']) {
  for (const d of delays) {
    let caught = 0, escaped = 0, assignFailed = 0
    const gapsUs = []
    for (let i = 0; i < REPS; i++) {
      const marker = `${tag}${kind === 'bash' ? 1 : 2}${String(d).padStart(3, '0')}${i}`
      const args = kind === 'bash'
        ? ['-c', `sleep 300.${marker} </dev/null >/dev/null 2>&1 & exit 0`]
        : ['-e', `require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)','${marker}'],{detached:true,stdio:'ignore'}).unref()`]
      const t0 = performance.now()
      const child = spawn(kind === 'bash' ? BASH : process.execPath, args, { stdio: 'ignore', windowsHide: true })
      if (d) busy(d)
      const job = createKillOnCloseJob()
      try { assignPid(job, child.pid) } catch (e) { assignFailed++ }
      gapsUs.push(Math.round((performance.now() - t0) * 1000))
      await new Promise((r) => child.on('exit', r))
      await sleep(kind === 'bash' ? 300 : 800)
      closeJob(job)
      await sleep(700)
      const left = findByCmd(marker)
      if (left.length) { escaped++; left.forEach(kill) } else caught++
    }
    const row = { kind, delayMs: d, spawnToAssignUs: gapsUs, caught, escaped, assignFailed }
    rows.push(row)
    console.log(JSON.stringify(row))
  }
}
