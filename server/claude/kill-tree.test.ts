import { spawn } from 'node:child_process'
import { describe, it, expect } from 'vitest'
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
    const deadline = Date.now() + 3000
    while (alive(grandPid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    expect(alive(child.pid!)).toBe(false)
    expect(alive(grandPid)).toBe(false)
  })

  it('ignores pids that cannot name a single process tree', async () => {
    // process.kill(-0) / kill(-(-1)) would signal our own group or everything we may signal.
    await expect(killTree(0)).resolves.toBeUndefined()
    await expect(killTree(-1)).resolves.toBeUndefined()
    expect(alive(process.pid)).toBe(true)
  })

  it('treats a process that is already gone as done', async () => {
    const child = spawn(process.execPath, ['-e', ''], { detached: process.platform !== 'win32', stdio: 'ignore' })
    await new Promise((r) => child.once('close', r))
    await expect(killTree(child.pid!)).resolves.toBeUndefined()
  })
})
