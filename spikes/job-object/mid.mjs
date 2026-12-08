// Middle process: on "go" (or at once with --now) start two long-lived grandchildren, print their PIDs, exit.
import { spawn } from 'node:child_process'

const start = () => {
  // An extra argument (a marker) makes the grandchildren findable by command line.
  const keep = ['-e', 'setInterval(()=>{}, 1000)', ...process.argv.slice(2).filter((a) => a !== '--now')]
  const a = spawn(process.execPath, keep, { detached: true, stdio: 'ignore', windowsHide: true })
  const b = spawn(process.execPath, keep, { detached: false, stdio: 'ignore', windowsHide: true })
  a.unref(); b.unref()
  process.stdout.write(`GC ${a.pid} ${b.pid}\n`, () => process.exit(0))
}
if (process.argv.includes('--now')) start()
else process.stdin.once('data', start)
