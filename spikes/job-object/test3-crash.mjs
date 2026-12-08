// Checks 3 + 4: the holder (stand-in Sennit) is killed with taskkill /F. Does the OS closing its job handle kill the tree?
// Usage: node test3-crash.mjs [direct|bash|powershell]  — how the holder is launched (its parent process).
// The holder is started detached so it is not in this driver's libuv job.
import { execFileSync } from 'node:child_process'
import { inAnyJob } from './job.mjs'
import { BASH, sleep, spawn, findByCmd, kill, waitLine } from './common.mjs'

const via = process.argv[2] ?? 'direct'
const parentOf = (pid) => execFileSync('powershell.exe', ['-NoProfile', '-Command',
  `$p=(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId; (Get-CimInstance Win32_Process -Filter "ProcessId=$p").Name`], { encoding: 'utf8' }).trim()
console.log(`driver ${process.version}, driver's parent: ${parentOf(process.pid)}, driver in a job: ${inAnyJob()}, holder via: ${via}`)
for (const mode of (process.env.MODES ?? 'none,child,self,selflate').split(',')) {
  const marker = `${String(Date.now() % 100000).padStart(5, '0')}${mode.length}`
  const node = process.execPath.replaceAll('\\', '/')
  const [cmd, args] = via === 'bash' ? [BASH, ['-c', `"${node}" holder.mjs ${mode} ${marker}; true`]]
    : via === 'powershell' ? ['powershell.exe', ['-NoProfile', '-Command', `& '${process.execPath}' holder.mjs ${mode} ${marker}`]]
    : [process.execPath, ['holder.mjs', mode, marker]]
  const launcher = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], detached: via !== 'powershell', windowsHide: true }) // PowerShell exits at once without a console (DETACHED_PROCESS)
  const m = await waitLine(launcher.stdout, /READY (\d+)[^\n]*\n/)
  const holderPid = Number(m[1])
  const holderParent = parentOf(holderPid)
  await sleep(500)
  const before = findByCmd(marker).filter((p) => p !== holderPid)
  execFileSync('taskkill', ['/PID', String(holderPid), '/F'], { stdio: 'ignore' })
  await sleep(1500)
  const after = findByCmd(marker)
  after.forEach(kill)
  kill(launcher.pid)
  console.log(JSON.stringify({ mode, holderParent, ready: m[0].trim(), liveBeforeKill: before.length, survivorsAfterKill: after.length }))
}
