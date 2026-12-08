import { spawn } from 'node:child_process'
import { once } from 'node:events'
import type { Readable } from 'node:stream'
import { describe, it, expect, afterEach } from 'vitest'
import type { KillOnCloseJob } from './job-object.ts'
import { createKillOnCloseJob } from './job-object.ts'

const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

async function waitFor(get: () => boolean, what: string, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!get()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

function firstLine(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = ''
    stream.setEncoding('utf8')
    stream.on('data', (c: string) => {
      buf += c
      const i = buf.indexOf('\n')
      if (i >= 0) resolve(buf.slice(0, i).trim())
    })
    stream.on('end', () => reject(new Error('stream ended before a line')))
  })
}

const GRANDCHILD_SCRIPT = `
const { spawn } = require('node:child_process')
const g = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 300000)'], { detached: true, stdio: 'ignore' })
g.unref()
console.log(g.pid)
`

let leftover: number | undefined
let openJob: KillOnCloseJob | null = null
afterEach(() => {
  openJob?.close()
  openJob = null
  if (leftover !== undefined) { try { process.kill(leftover) } catch { /* already gone */ } }
  leftover = undefined
})

describe.runIf(process.platform === 'win32')('kill-on-close job', () => {
  it('kills a detached grandchild whose parent already exited when the job closes', async () => {
    const job = createKillOnCloseJob()
    openJob = job
    expect(job).not.toBeNull()
    if (!job) return
    const parent = spawn(process.execPath, ['-e', GRANDCHILD_SCRIPT], { stdio: ['ignore', 'pipe', 'ignore'] })
    expect(job.assign(parent.pid!)).toBe(true)
    const gpid = Number(await firstLine(parent.stdout))
    leftover = gpid
    await once(parent, 'exit')
    expect(isAlive(gpid)).toBe(true)
    job.close()
    await waitFor(() => !isAlive(gpid), 'grandchild gone')
  })

  it('assign returns false (no throw) for a process that already exited', async () => {
    const child = spawn(process.execPath, ['-e', ''])
    await once(child, 'exit')
    const job = createKillOnCloseJob()
    openJob = job
    expect(job).not.toBeNull()
    if (!job) return
    expect(job.assign(child.pid!)).toBe(false)
    job.close()
    job.close() // idempotent
  })
})

describe.runIf(process.platform !== 'win32')('elsewhere', () => {
  it('creates no job', () => expect(createKillOnCloseJob()).toBeNull())
})
