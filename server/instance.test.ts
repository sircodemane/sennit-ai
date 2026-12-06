import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tmpHome } from '../test/helpers.ts'
import { claimInstance, releaseInstance } from './instance.ts'

let home: string
let cleanup: () => Promise<void>

beforeEach(async () => {
  const tmp = await tmpHome()
  home = tmp.dir
  cleanup = tmp.cleanup
})
afterEach(() => cleanup())

const file = () => path.join(home, 'server.json')
const readFile = async () => JSON.parse(await fs.readFile(file(), 'utf8'))

/** The pid of a process that has already exited. */
function deadPid(): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', shell: false })
    child.once('error', reject)
    child.once('exit', () => resolve(child.pid!))
  })
}

describe('claimInstance', () => {
  it('claims on an empty home and writes pid, port and token', async () => {
    const info = { pid: process.pid, port: 7373, token: 'tok-1' }
    expect(await claimInstance(home, info)).toEqual({ claimed: true })
    expect(await readFile()).toEqual(info)
  })

  it('creates the home folder when it does not exist yet', async () => {
    const nested = path.join(home, 'not', 'yet')
    expect(await claimInstance(nested, { pid: process.pid, port: 1, token: 't' })).toEqual({ claimed: true })
  })

  it.skipIf(process.platform === 'win32')('creates the home folder 0700 (M5)', async () => {
    const nested = path.join(home, 'new-home')
    await claimInstance(nested, { pid: process.pid, port: 1, token: 't' })
    expect((await fs.stat(nested)).mode & 0o777).toBe(0o700)
  })

  it.skipIf(process.platform === 'win32')('writes server.json readable only by the user', async () => {
    await claimInstance(home, { pid: process.pid, port: 7373, token: 't' })
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600)
  })

  it('refuses a second claim while the first names a live pid, and returns the first info', async () => {
    const first = { pid: process.pid, port: 7373, token: 'first' }
    await claimInstance(home, first)
    const second = await claimInstance(home, { pid: process.pid, port: 7374, token: 'second' })
    expect(second).toEqual({ claimed: false, existing: first })
    expect(await readFile()).toEqual(first)
  })

  it('replaces a server.json whose pid is dead', async () => {
    const pid = await deadPid()
    await fs.writeFile(file(), JSON.stringify({ pid, port: 7373, token: 'old' }))
    const info = { pid: process.pid, port: 7375, token: 'new' }
    expect(await claimInstance(home, info)).toEqual({ claimed: true })
    expect(await readFile()).toEqual(info)
  })

  it('replaces a malformed server.json', async () => {
    await fs.writeFile(file(), '{ not json')
    expect(await claimInstance(home, { pid: process.pid, port: 1, token: 't' })).toEqual({ claimed: true })
    await fs.writeFile(file(), JSON.stringify({ pid: 'x', port: 1 }))
    expect(await claimInstance(home, { pid: process.pid, port: 2, token: 'u' })).toEqual({ claimed: true })
    expect(await readFile()).toEqual({ pid: process.pid, port: 2, token: 'u' })
  })

  it('replaces a live pid that the isAlive check says is not a Sennit (pid reuse)', async () => {
    await fs.writeFile(file(), JSON.stringify({ pid: process.pid, port: 7373, token: 'old' }))
    const asked: unknown[] = []
    const info = { pid: process.pid, port: 7376, token: 'new' }
    const r = await claimInstance(home, info, { isAlive: async (e) => { asked.push(e); return false } })
    expect(r).toEqual({ claimed: true })
    expect(asked).toEqual([{ pid: process.pid, port: 7373, token: 'old' }])
    expect(await readFile()).toEqual(info)
  })

  it('keeps a live pid that the isAlive check confirms', async () => {
    const first = { pid: process.pid, port: 7373, token: 'first' }
    await fs.writeFile(file(), JSON.stringify(first))
    const r = await claimInstance(home, { pid: process.pid, port: 1, token: 't' }, { isAlive: async () => true })
    expect(r).toEqual({ claimed: false, existing: first })
  })
})

describe('releaseInstance', () => {
  it('removes server.json when it names this process', async () => {
    await claimInstance(home, { pid: process.pid, port: 7373, token: 't' })
    await releaseInstance(home)
    await expect(fs.stat(file())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves a server.json that names another process', async () => {
    const other = { pid: process.pid + 1, port: 7373, token: 't' }
    await fs.writeFile(file(), JSON.stringify(other))
    await releaseInstance(home)
    expect(await readFile()).toEqual(other)
  })

  it('does nothing when there is no server.json', async () => {
    await expect(releaseInstance(home)).resolves.toBeUndefined()
  })
})
