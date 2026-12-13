import { execFileSync, spawn } from 'node:child_process'
import { describe, it, expect } from 'vitest'
import { waitFor } from '../../test/wait.ts'
import { killTree } from './kill-tree.ts'

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('killTree', () => {
  it('kills a process and the child it started', async () => {
    // Parent starts a grandchild that ignores SIGTERM, prints its pid, then both sleep.
    const grandchild = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"
    const parent = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' });
      console.log(c.pid); setInterval(() => {}, 1000)`
    const child = spawn(process.execPath, ['-e', parent], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'] })
    const grandPid = await new Promise<number>((resolve) => child.stdout.once('data', (d) => resolve(Number(String(d).trim()))))
    const closed = new Promise((r) => child.once('close', r))
    expect(alive(child.pid!)).toBe(true)
    expect(alive(grandPid)).toBe(true)

    await killTree(child.pid!, { graceMs: 50, pollMs: 10 })
    await closed
    await waitFor(() => !alive(grandPid), 'the grandchild to die')
    expect(alive(child.pid!)).toBe(false)
    expect(alive(grandPid)).toBe(false)
  })

  it('ignores pids that cannot name a single process tree', async () => {
    // process.kill(-0) / kill(-(-1)) would signal our own group or everything we may signal.
    await expect(killTree(0)).resolves.toBeUndefined()
    await expect(killTree(-1)).resolves.toBeUndefined()
    expect(alive(process.pid)).toBe(true)
  })

  // A group whose only member has exited but not been reaped: the state a group is in between its leader dying and its
  // parent calling waitpid. The holder starts the leader, waits until ps shows it as a zombie, then blocks its own event
  // loop so libuv cannot reap it, and only then hands the pid over.
  it.skipIf(process.platform === 'win32')('treats a group of only unreaped zombies as gone', async () => {
    const holderScript = `const cp = require('child_process')
      const c = cp.spawn('/bin/sh', ['-c', 'exit 0'], { detached: true, stdio: 'ignore' })
      const stat = () => { try { return cp.execFileSync('ps', ['-o', 'stat=', '-p', String(c.pid)], { encoding: 'utf8' }).trim() } catch { return '' } }
      for (const end = Date.now() + 10000; Date.now() < end && !stat().startsWith('Z');) {}
      require('fs').writeSync(1, c.pid + '\\n')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)`
    const holder = spawn(process.execPath, ['-e', holderScript], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      const pid = await new Promise<number>((resolve) => holder.stdout.once('data', (d) => resolve(Number(String(d).trim()))))
      expect(execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()).toMatch(/^Z/)
      const outcome = (f: () => unknown) => { try { f(); return 'ok' } catch (e) { return (e as NodeJS.ErrnoException).code } }
      console.log(`${process.platform}: kill(-pgid, 0) on a zombie-only group: ${outcome(() => process.kill(-pid, 0))}; kill(pid, 0): ${outcome(() => process.kill(pid, 0))}`)
      await expect(killTree(pid, { graceMs: 50, pollMs: 10 })).resolves.toBeUndefined()
    } finally {
      holder.kill('SIGKILL')
    }
  })

  it('treats a process that is already gone as done', async () => {
    const child = spawn(process.execPath, ['-e', ''], { detached: process.platform !== 'win32', stdio: 'ignore' })
    await new Promise((r) => child.once('close', r))
    await expect(killTree(child.pid!)).resolves.toBeUndefined()
  })
})
