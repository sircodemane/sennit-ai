import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '../../test/wait.ts'
import { killTree } from '../claude/kill-tree.ts'
import type { KillOnCloseJob } from '../claude/job-object.ts'
import { canonicalPath } from '../paths.ts'
import { CommandError, PluginCommands, commandEnv } from './commands.ts'

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
const node = process.execPath
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}
const windowsHint = process.platform === 'win32' ? '; a .cmd or .bat program cannot run without a shell' : ''

let commands: PluginCommands[] = []
let dirs: string[] = []
const make = (o: ConstructorParameters<typeof PluginCommands>[0] = {}) => {
  const c = new PluginCommands(o)
  commands.push(c)
  return c
}
const tempDir = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-commands-'))
  dirs.push(d)
  return d
}
/** A file the grandchild fixture writes its grandchild's pid to; resolves with that pid once it is there. */
const grandchildPid = async (file: string) =>
  Number(await waitFor(() => fs.readFile(file, 'utf8').catch(() => ''), 'the grandchild pid'))

afterEach(async () => {
  await Promise.all(commands.map((c) => c.stopAll()))
  await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })))
  commands = []
  dirs = []
})

describe('commandEnv', () => {
  it("drops Claude Code's and Sennit's own keys", () => {
    expect(commandEnv({ PATH: 'x', SENNIT_TOKEN: 't', CLAUDE_CODE_X: 'y', CLAUDECODE: '1' })).toEqual({ PATH: 'x' })
  })

  it.runIf(process.platform === 'win32')('compares keys upper-cased on Windows', () => {
    expect(commandEnv({ Path: 'x', sennit_home: 'h', claudecode: '1', Claude_Code_Y: 'y' })).toEqual({ Path: 'x' })
  })
})

describe('PluginCommands.run', () => {
  it('runs the program with its arguments, without a shell', async () => {
    const result = await make().run('p', [node, fixture('echo.mjs'), 'a b'], process.cwd())
    expect(result).toEqual({ exitCode: 0, stdout: 'a b\n', stderr: '', truncated: false })
  })

  it('reports a non-zero exit and stderr', async () => {
    const result = await make().run('p', [node, fixture('fail.mjs')], process.cwd())
    expect(result).toMatchObject({ exitCode: 3, stderr: 'boom\n' })
  })

  it('runs in the folder it is given', async () => {
    const dir = await tempDir()
    const result = await make().run('p', [node, fixture('cwd.mjs')], dir)
    expect(await canonicalPath(result.stdout)).toBe(await canonicalPath(dir))
  })

  it('keeps at most outputBytes of a stream and says it cut the rest', async () => {
    const result = await make({ outputBytes: 1000 }).run('p', [node, fixture('flood.mjs'), '3000'], process.cwd())
    expect(result.stdout.length).toBe(1000)
    expect(result.truncated).toBe(true)
  })

  it('names a program it cannot find', async () => {
    await expect(make().run('p', ['sennit-no-such-program-xyz'], process.cwd())).rejects.toThrow(
      new CommandError(`program not found: sennit-no-such-program-xyz${windowsHint}`),
    )
  })

  it.runIf(process.platform === 'win32')('never runs a .cmd program through a shell', async () => {
    await expect(make().run('p', ['npm', '--version'], process.cwd())).rejects.toThrow(
      `program not found: npm${windowsHint}`,
    )
    await expect(make().run('p', ['npm.cmd', '--version'], process.cwd())).rejects.toThrow(
      `program not found: npm.cmd${windowsHint}`,
    )
  })

  it('stops a command at the time limit, with its process', async () => {
    const pids: number[] = []
    const c = make({
      timeoutMs: 300,
      createJob: () => null,
      killTree: (pid) => { pids.push(pid); return killTree(pid) },
    })
    await expect(c.run('p', [node, fixture('forever.mjs')], process.cwd())).rejects.toThrow(
      new CommandError('timed out after 1 s'),
    )
    expect(pids).toHaveLength(1)
    await waitFor(() => !alive(pids[0]), 'the command to be gone')
    expect(c.running('p')).toBe(0)
  })

  it.each([
    ['as the machine allows (a job object on Windows when one loads)', {}],
    ['with no job object (killTree)', { createJob: () => null }],
  ])('stopFor ends a command and the grandchild it started, then resolves: %s', async (_, o) => {
    const file = path.join(await tempDir(), 'pid')
    const c = make(o)
    const order: string[] = []
    const run = c.run('p', [node, fixture('grandchild.mjs'), file], process.cwd())
      .catch((e: Error) => { order.push(`run: ${e.message}`) })
    const pid = await grandchildPid(file)
    expect(alive(pid)).toBe(true)
    await c.stopFor('p')
    order.push('stopFor')
    await run
    expect(order).toEqual(['run: stopped', 'stopFor'])
    await waitFor(() => !alive(pid), 'the grandchild to be gone')
  })

  it('stops through the job object when there is one', async () => {
    const file = path.join(await tempDir(), 'pid')
    const tree = vi.fn(killTree)
    // Stands in for a kill-on-close job, on any machine: closing it (once) kills the tree.
    let jobPid = 0
    let open = true
    const job = {
      assign: vi.fn((pid: number) => { jobPid = pid; return true }),
      close: vi.fn(() => { if (open) void killTree(jobPid); open = false }),
    }
    const c = make({ createJob: () => job, killTree: tree })
    const run = c.run('p', [node, fixture('grandchild.mjs'), file], process.cwd())
    const pid = await grandchildPid(file)
    await c.stopFor('p')
    await expect(run).rejects.toThrow('stopped')
    expect(job.close).toHaveBeenCalled()
    expect(tree).not.toHaveBeenCalled()
    await waitFor(() => !alive(pid), 'the grandchild to be gone')
  })

  it('falls back to killTree when the process cannot join the job', async () => {
    const job: KillOnCloseJob = { assign: vi.fn(() => false), close: vi.fn() }
    const tree = vi.fn(killTree)
    const c = make({ createJob: () => job, killTree: tree })
    const run = c.run('p', [node, fixture('forever.mjs')], process.cwd())
    await c.stopFor('p')
    await expect(run).rejects.toThrow('stopped')
    expect(job.close).toHaveBeenCalled()
    expect(tree).toHaveBeenCalledTimes(1)
  })

  it('closes the job after a normal exit, so a leftover grandchild ends too', async () => {
    const job: KillOnCloseJob = { assign: vi.fn(() => true), close: vi.fn() }
    const result = await make({ createJob: () => job }).run('p', [node, fixture('echo.mjs')], process.cwd())
    expect(result.exitCode).toBe(0)
    expect(job.close).toHaveBeenCalled()
  })

  it('stops when the signal aborts', async () => {
    const c = make()
    const abort = new AbortController()
    const run = c.run('p', [node, fixture('forever.mjs')], process.cwd(), abort.signal)
    abort.abort()
    await expect(run).rejects.toThrow(new CommandError('stopped'))
    expect(c.running('p')).toBe(0)
  })

  it('does not start a command whose signal has already aborted', async () => {
    const createJob = vi.fn(() => null)
    const c = make({ createJob })
    await expect(c.run('p', [node, fixture('forever.mjs')], process.cwd(), AbortSignal.abort())).rejects.toThrow('stopped')
    expect(createJob).not.toHaveBeenCalled()
  })

  it('runs at most perPlugin commands of one plugin at once', async () => {
    const c = make({ perPlugin: 1 })
    const first = c.run('p', [node, fixture('forever.mjs')], process.cwd())
    first.catch(() => {})
    expect(c.running('p')).toBe(1)
    await expect(c.run('p', [node, fixture('echo.mjs')], process.cwd())).rejects.toThrow(
      new CommandError('too many commands running (1 at most)'),
    )
    await expect(c.run('q', [node, fixture('echo.mjs'), 'ok'], process.cwd())).resolves.toMatchObject({ stdout: 'ok\n' })
    await c.stopAll()
    await expect(first).rejects.toThrow('stopped')
    expect(c.running('p')).toBe(0)
  })
})
