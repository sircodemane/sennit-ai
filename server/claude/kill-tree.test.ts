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

  // macOS answers kill(-pgid, …) with EPERM when every member left is an unreaped zombie (#39); Linux answers ok.
  // These cases hold a group in that state on purpose: a holder process starts the group's leader and blocks its own
  // event loop, so libuv cannot reap the leader once it dies.
  describe.skipIf(process.platform === 'win32')('a group whose members are unreaped zombies', () => {
    const psStat = (pid: number) => {
      try { return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim() } catch { return '' }
    }
    /** Start `sh -c <script>` as a group leader under a holder that never reaps it; resolve its pid once ps shows `state`. */
    async function holdGroup(script: string, state: 'S' | 'Z') {
      const holderScript = `const cp = require('child_process')
        const c = cp.spawn('/bin/sh', ['-c', ${JSON.stringify(script)}], { detached: true, stdio: 'ignore' })
        const stat = () => { try { return cp.execFileSync('ps', ['-o', 'stat=', '-p', String(c.pid)], { encoding: 'utf8' }).trim() } catch { return '' } }
        for (const end = Date.now() + 10000; Date.now() < end && !stat().startsWith(${JSON.stringify(state)});) {}
        require('fs').writeSync(1, c.pid + '\\n')
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)`
      const holder = spawn(process.execPath, ['-e', holderScript], { stdio: ['ignore', 'pipe', 'inherit'] })
      const pid = await new Promise<number>((resolve) => holder.stdout.once('data', (d) => resolve(Number(String(d).trim()))))
      return { pid, release: () => holder.kill('SIGKILL') }
    }

    it('treats a group that is only zombies when the kill starts as gone', async () => {
      const { pid, release } = await holdGroup('exit 0', 'Z')
      try {
        expect(psStat(pid)).toMatch(/^Z/)
        await expect(killTree(pid, { graceMs: 50, pollMs: 10 })).resolves.toBeUndefined()
      } finally {
        release()
      }
    })

    it('treats a group that turns into zombies during the grace as gone', async () => {
      const { pid, release } = await holdGroup('exec sleep 60', 'S')
      try {
        // The SIGTERM kills the sleep and the holder leaves it a zombie, so the poll (or, if it outlasts the grace, the
        // SIGKILL) meets a group of only zombies.
        await expect(killTree(pid, { graceMs: 50, pollMs: 10 })).resolves.toBeUndefined()
        await waitFor(() => psStat(pid).startsWith('Z'), 'the leader to be an unreaped zombie')
      } finally {
        release()
      }
    })
  })

  it('treats a process that is already gone as done', async () => {
    const child = spawn(process.execPath, ['-e', ''], { detached: process.platform !== 'win32', stdio: 'ignore' })
    await new Promise((r) => child.once('close', r))
    await expect(killTree(child.pid!)).resolves.toBeUndefined()
  })
})
