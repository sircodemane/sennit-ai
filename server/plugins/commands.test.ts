import { EventEmitter } from 'node:events'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '../../test/wait.ts'
import { killTree } from '../claude/kill-tree.ts'
import type { KillOnCloseJob } from '../claude/job-object.ts'
import { canonicalPath } from '../paths.ts'
import { CommandError, PluginCommands, commandEnv, resolveProgram } from './commands.ts'
import type { ProgramFiles } from './commands.ts'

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

describe('resolveProgram', () => {
  const win = process.platform === 'win32'
  /** A folder with an empty program file in it (named with .exe on Windows, made executable elsewhere). */
  const binWith = async (dir: string, file: string) => {
    await fs.mkdir(dir, { recursive: true })
    const p = path.join(dir, file)
    await fs.writeFile(p, '')
    if (!win) await fs.chmod(p, 0o755)
    return p
  }
  // PATHEXT in lower case, so the path answered (the PATH folder joined with name and extension) matches the file's name.
  const env = (dirs: string[], extra: Record<string, string> = {}) => ({
    PATH: dirs.join(path.delimiter),
    PATHEXT: '.com;.exe;.bat;.cmd',
    ...extra,
  })
  /** Stand-in file calls: `entries` exist and run; realpath answers EACCES for them, as for an app execution alias. */
  const aliasFiles = (entries: string[], realpath: (p: string) => string = (p) => p): ProgramFiles => ({
    isEntry: (p) => entries.includes(p),
    executable: () => true,
    realpath: (p) => {
      if (entries.includes(p)) throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' })
      return realpath(p)
    },
  })

  it('finds a program whose real path cannot be read (an app execution alias)', () => {
    const bin = path.resolve(os.tmpdir(), 'sennit-alias-bin')
    const alias = path.join(bin, win ? 'winget.exe' : 'winget')
    expect(resolveProgram('winget', env([bin]), path.resolve(os.tmpdir(), 'project'), aliasFiles([alias]))).toBe(alias)
  })

  it("checks such a program by its folder's real path when its own cannot be read", () => {
    const bin = path.resolve(os.tmpdir(), 'sennit-alias-bin')
    const project = path.resolve(os.tmpdir(), 'sennit-alias-project')
    const alias = path.join(bin, win ? 'winget.exe' : 'winget')
    const files = aliasFiles([alias], (p) => (p === bin ? path.join(project, 'bin') : p)) // bin is a link into the project
    expect(() => resolveProgram('winget', env([bin]), project, files)).toThrow(
      new CommandError('winget resolves inside the project; plugin commands run programs from the system PATH only'),
    )
  })

  it.runIf(win)('finds a real app execution alias when this machine has winget', (ctx) => {
    const apps = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps')
    // lstat, not existsSync: an alias cannot be stat'ed, so existsSync answers false for it.
    const there = (() => {
      try {
        fsSync.lstatSync(path.join(apps, 'winget.exe'))
        return true
      } catch {
        return false
      }
    })()
    if (!process.env.LOCALAPPDATA || !there) ctx.skip()
    const found = resolveProgram('winget', { PATH: apps, PATHEXT: '.exe' }, process.cwd())
    expect(found.toLowerCase()).toBe(path.join(apps, 'winget.exe').toLowerCase())
  })

  it.runIf(process.platform !== 'win32')('answers a link on PATH by its own path, not its target', async () => {
    const root = await canonicalPath(await tempDir())
    const bin = path.join(root, 'bin')
    await fs.mkdir(bin)
    await fs.symlink(node, path.join(bin, 'mynode'))
    expect(resolveProgram('mynode', env([bin]), path.join(root, 'project'))).toBe(path.join(bin, 'mynode'))
  })

  it('finds a bare name on PATH and answers its absolute path', async () => {
    const root = await canonicalPath(await tempDir())
    const tool = await binWith(path.join(root, 'bin'), win ? 'tool.exe' : 'tool')
    expect(resolveProgram('tool', env([path.join(root, 'bin')]), path.join(root, 'project'))).toBe(tool)
  })

  it('takes the first PATH folder that has it', async () => {
    const root = await canonicalPath(await tempDir())
    const first = await binWith(path.join(root, 'a'), win ? 'tool.exe' : 'tool')
    await binWith(path.join(root, 'b'), win ? 'tool.exe' : 'tool')
    expect(resolveProgram('tool', env([path.join(root, 'a'), path.join(root, 'b')]), path.join(root, 'project'))).toBe(first)
  })

  it('never looks in empty or relative PATH entries (the current folder)', async () => {
    const root = await canonicalPath(await tempDir())
    await binWith(path.join(root, 'bin'), win ? 'tool.exe' : 'tool')
    // A relative path to the folder that has it; across Windows drives there is none, and only '' and '.' are tried.
    const relative = path.relative(process.cwd(), path.join(root, 'bin'))
    const entries = path.isAbsolute(relative) ? ['', '.'] : ['', '.', relative]
    expect(() => resolveProgram('tool', env(entries), path.join(root, 'project'))).toThrow(
      new CommandError(`program not found: tool${windowsHint}`),
    )
  })

  it('refuses a program that resolves inside the project', async () => {
    const root = await canonicalPath(await tempDir())
    const project = path.join(root, 'project')
    await binWith(path.join(project, 'bin'), win ? 'tool.exe' : 'tool')
    expect(() => resolveProgram('tool', env([path.join(project, 'bin')]), project)).toThrow(
      new CommandError('tool resolves inside the project; plugin commands run programs from the system PATH only'),
    )
  })

  it('leaves a program named by its path as it is', () => {
    expect(resolveProgram(node, env([]), process.cwd())).toBe(node)
  })

  it.runIf(win)('tries each PATHEXT extension in order, and refuses a .cmd or .bat', async () => {
    const root = await canonicalPath(await tempDir())
    const bin = path.join(root, 'bin')
    await binWith(bin, 'tool.cmd')
    const exe = await binWith(bin, 'tool.exe')
    const project = path.join(root, 'project')
    expect(resolveProgram('tool', env([bin], { PATHEXT: '.com;.exe;.cmd' }), project)).toBe(exe)
    expect(() => resolveProgram('tool', env([bin], { PATHEXT: '.cmd;.exe' }), project)).toThrow(
      new CommandError(`program not found: tool${windowsHint}`),
    )
    expect(resolveProgram('tool.exe', env([bin]), project)).toBe(exe)
  })
})

describe('PluginCommands.run', () => {
  it.runIf(process.platform === 'win32')('never runs a program from the project folder, even when Windows would look there', async () => {
    const project = await canonicalPath(await tempDir())
    await fs.copyFile(node, path.join(project, 'node.exe'))
    const saved = { flag: process.env.NoDefaultCurrentDirectoryInExePath, path: process.env.PATH }
    delete process.env.NoDefaultCurrentDirectoryInExePath // as in a Sennit started outside Claude Code
    process.env.PATH = `${path.dirname(node)}${path.delimiter}${saved.path ?? ''}`
    try {
      const result = await make().run('p', ['node', '-e', 'console.log(process.execPath)'], project)
      expect(result.exitCode).toBe(0)
      expect(result.stdout.trim().toLowerCase()).not.toContain(project.toLowerCase())
    } finally {
      if (saved.flag === undefined) delete process.env.NoDefaultCurrentDirectoryInExePath
      else process.env.NoDefaultCurrentDirectoryInExePath = saved.flag
      process.env.PATH = saved.path
    }
  })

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

  describe('with a stand-in child process', () => {
    /** A child that does only what the test makes it do. `stdio: false` is what Node returns when spawn fails with EMFILE. */
    const fakeChild = (o: { pid?: number; stdio?: boolean } = {}) =>
      Object.assign(new EventEmitter(), {
        pid: 'pid' in o ? o.pid : 4242,
        stdout: o.stdio === false ? null : new PassThrough(),
        stderr: o.stdio === false ? null : new PassThrough(),
      })
    const withChild = (child: ReturnType<typeof fakeChild>, o: ConstructorParameters<typeof PluginCommands>[0] = {}) => {
      const tree = vi.fn(async () => {})
      const c = make({ createJob: () => null, killTree: tree, spawn: (() => child) as never, ...o })
      return { c, tree }
    }
    afterEach(() => { vi.useRealTimers() })

    it('a stop after the command exited leaves its result alone', async () => {
      const child = fakeChild()
      const { c } = withChild(child)
      const run = c.run('p', [node], process.cwd())
      child.stdout!.write('done\n')
      child.emit('exit', 0, null) // a leftover still holds the pipe, so no 'close' yet
      const stopped = c.stopFor('p')
      child.emit('close', 0, null)
      await expect(run).resolves.toMatchObject({ exitCode: 0, stdout: 'done\n' })
      await stopped
    })

    it('the time limit ends with the exit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const child = fakeChild()
      const { c, tree } = withChild(child, { timeoutMs: 1000 })
      const run = c.run('p', [node], process.cwd())
      child.emit('exit', 0, null)
      await vi.advanceTimersByTimeAsync(1000)
      child.emit('close', 0, null)
      await expect(run).resolves.toMatchObject({ exitCode: 0 })
      expect(tree.mock.calls.length).toBe(process.platform === 'win32' ? 0 : 1) // only the post-exit group sweep
    })

    it("resolves after closeGraceMs when 'close' never comes after the exit", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const child = fakeChild()
      const { c } = withChild(child, { closeGraceMs: 50 })
      const run = c.run('p', [node], process.cwd())
      child.emit('exit', 7, null)
      await vi.advanceTimersByTimeAsync(50)
      await expect(run).resolves.toMatchObject({ exitCode: 7 })
      expect(c.running('p')).toBe(0)
    })

    it("rejects a stopped run after closeGraceMs when 'close' never comes after the kill", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const child = fakeChild()
      const { c, tree } = withChild(child, { closeGraceMs: 50 })
      const run = c.run('p', [node], process.cwd())
      run.catch(() => {})
      const stopped = c.stopFor('p')
      await vi.advanceTimersByTimeAsync(0)
      expect(tree).toHaveBeenCalledWith(4242)
      await vi.advanceTimersByTimeAsync(50)
      await expect(run).rejects.toThrow(new CommandError('stopped'))
      await stopped
    })

    it('survives a spawn that fails with no stdio (EMFILE)', async () => {
      const child = fakeChild({ pid: undefined, stdio: false })
      const { c } = withChild(child)
      const run = c.run('p', [node], process.cwd())
      expect(c.running('p')).toBe(1)
      child.emit('error', Object.assign(new Error('spawn prog EMFILE'), { code: 'EMFILE' }))
      await expect(run).rejects.toThrow(new CommandError(`could not start ${node}: spawn prog EMFILE`))
      expect(c.running('p')).toBe(0)
    })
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
