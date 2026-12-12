import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloneExists, copyConfig, git, gitEnv, makeDeletable, PushRefused } from './git.ts'
import { killTree } from '../claude/kill-tree.ts'
import { waitFor } from '../../test/wait.ts'

// Lets a test make `git merge --abort` fail; every other git call runs for real.
const failAbort = vi.hoisted(() => ({ on: false }))
// Every git run through the module's execFile, so a test can count spawns.
const spawned = vi.hoisted(() => ({ args: [] as string[][] }))
vi.mock('node:child_process', async (importOriginal) => {
  const cp = await importOriginal<typeof import('node:child_process')>()
  const { promisify: p } = await import('node:util')
  const real = p(cp.execFile) as (file: string, args: string[], o: object) => Promise<{ stdout: string; stderr: string }>
  const execFile = Object.assign((...a: Parameters<typeof cp.execFile>) => cp.execFile(...a), {
    [p.custom]: (file: string, args: string[], o: object) => {
      spawned.args.push(args)
      return failAbort.on && args.join(' ') === 'merge --abort'
        ? Promise.reject(Object.assign(new Error('Command failed: git merge --abort'), { code: 128, stderr: 'fatal: abort broke\n' }))
        : real(file, args, o)
    },
  })
  return { ...cp, execFile }
})

const run = promisify(execFile)
const commitArgs = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q']

type Fixture = { repo: string; outside: string; clone: string; clone2: string }
const made: string[] = []

/** A fresh checkout and a folder for clones, owned by the one test that asks for them. */
async function setup(): Promise<Fixture> {
  const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-git-repo-')))
  const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-git-clone-')))
  made.push(repo, outside)
  await run('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  await run('git', ['config', 'core.autocrlf', 'false'], { cwd: repo }) // byte-exact checkouts on Windows too
  await run('git', ['config', 'maintenance.auto', 'false'], { cwd: repo }) // no detached maintenance racing the cleanup below
  await write(repo, 'a.txt', 'a\n')
  await write(repo, 'pkg/b.txt', 'b\n')
  await write(repo, '.gitignore', '*.env\nnode_modules/\n.claude/\n')
  await run('git', ['add', '.'], { cwd: repo })
  await run('git', [...commitArgs, '-m', 'init'], { cwd: repo })
  await write(repo, 'x.env', 'SECRET=1\n')
  await write(repo, 'node_modules/p/config.json', '{}\n')
  await write(repo, '.claude/skills/s.md', '# skill\n')
  return { repo, outside, clone: path.join(outside, 'clones', 'csv'), clone2: path.join(outside, 'clones', 'other') }
}

async function write(repo: string, rel: string, text: string) {
  const file = path.join(repo, ...rel.split('/'))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}
async function currentBranch(dir: string) {
  return (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim()
}
async function exists(p: string) {
  return fs.access(p).then(() => true, () => false)
}

afterEach(async () => {
  for (const dir of made.splice(0)) await git.removeClone(dir)
})

// These tests run real git, whose per-process cost varies a lot by machine (Windows CI runners are several times slower).
describe('git', { timeout: 30_000 }, () => {
  it('identity reads the checkout\'s resolved name and email', async () => {
    const { repo } = await setup()
    expect(await git.identity(repo)).toEqual({})
    await run('git', ['config', 'user.name', 'Test'], { cwd: repo })
    await run('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    expect(await git.identity(repo)).toEqual({ name: 'Test', email: 'test@example.com' })
  })

  it('clones the repo on a new branch from HEAD, in the matching subfolder', async () => {
    const { repo, clone } = await setup()
    const info = await git.createClone({ projectPath: path.join(repo, 'pkg'), gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect(info).toEqual({ branch: 'sennit/csv', path: clone, sessionCwd: path.join(clone, 'pkg'), baseCommit: await git.head(repo) })
    expect(await currentBranch(repo)).toBe('main') // the project's checkout is untouched
    expect(await currentBranch(clone)).toBe('sennit/csv')
    expect(await fs.readFile(path.join(clone, 'pkg', 'b.txt'), 'utf8')).toBe('b\n')
    expect(await git.isClean(repo)).toBe(true)
    expect((await run('git', ['config', 'remote.origin.pushurl'], { cwd: clone })).stdout.trim()).toBe('sennit-blocks-pushes-from-this-clone')
  })

  it('clones onto another drive, where object files cannot be hardlinked', async (ctx) => {
    const { repo, clone } = await setup()
    // The project's own folder and the temp folder are on different volumes on some machines (D:\projects and C:\Users
    // on Windows, a separate /home on Linux). That is the only way to get a real cross-device clone here.
    const base = path.join(process.cwd(), 'node_modules')
    if ((await fs.stat(base)).dev === (await fs.stat(repo)).dev) return ctx.skip() // one volume: nothing to test
    const far = await fs.realpath(await fs.mkdtemp(path.join(base, '.sennit-git-clone-')))
    try {
      const farClone = path.join(far, 'clones', 'csv')
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: farClone, branch: 'sennit/csv' })
      expect(await currentBranch(farClone)).toBe('sennit/csv')
      expect(await fs.readFile(path.join(farClone, 'a.txt'), 'utf8')).toBe('a\n')
    } finally {
      await git.removeClone(far)
    }
  })

  it("createClone turns off git's auto maintenance in the clone", async () => {
    const { repo, clone } = await setup()
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect((await run('git', ['config', '--get', 'maintenance.auto'], { cwd: clone })).stdout.trim()).toBe('false')
  })

  it("gitEnv turns off optional locks and keeps the caller's env", () => {
    expect(gitEnv({ A: '1' })).toEqual({ A: '1', GIT_OPTIONAL_LOCKS: '0' })
    expect(gitEnv()).toMatchObject({ GIT_OPTIONAL_LOCKS: '0', PATH: process.env.PATH ?? process.env.Path })
  })

  it('copyConfig copies the same values with one read per side', async () => {
    const { repo, clone } = await setup()
    await run('git', ['clone', '-q', '--no-checkout', '--', repo, clone])
    await run('git', ['config', 'user.name', 'Local Person'], { cwd: repo })
    await run('git', ['config', 'core.eol', 'lf'], { cwd: repo })
    await run('git', ['config', '--add', 'core.hooksPath', 'first'], { cwd: repo })
    await run('git', ['config', '--add', 'core.hooksPath', 'last'], { cwd: repo })
    await run('git', ['config', 'user.email', 'same@example.invalid'], { cwd: repo })
    await run('git', ['config', 'user.email', 'same@example.invalid'], { cwd: clone })
    spawned.args.length = 0
    await copyConfig(repo, clone, ['user.name', 'user.email', 'user.signingkey', 'commit.gpgsign', 'gpg.format', 'core.autocrlf', 'core.eol', 'core.hooksPath'])
    // a read of each side, and one write for each value that differs: only autocrlf, eol, name and hooksPath do
    expect(spawned.args.filter((a) => a[0] === 'config' && !a.includes('--local'))).toHaveLength(2)
    expect(spawned.args.length).toBe(2 + 4)
    const got = async (key: string) => (await run('git', ['config', '--local', '--get', key], { cwd: clone }).catch(() => ({ stdout: '<unset>' }))).stdout.trim()
    expect(await Promise.all(['user.name', 'user.email', 'user.signingkey', 'core.autocrlf', 'core.eol', 'core.hooksPath'].map(got)))
      .toEqual(['Local Person', 'same@example.invalid', '<unset>', 'false', 'lf', 'last'])
  })

  it('a plain git push in the clone fails', async () => {
    const { repo, clone } = await setup()
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    await expect(run('git', ['push'], { cwd: clone })).rejects.toThrow()
    await expect(run('git', ['push', 'origin', 'sennit/csv'], { cwd: clone })).rejects.toThrow()
    expect(await git.branchExists(repo, 'sennit/csv')).toBe(false)
  })

  it("copies the checkout's local config, so commits in the clone use it", async () => {
    const { repo, clone } = await setup()
    await run('git', ['config', 'user.email', 'local@example.invalid'], { cwd: repo })
    await run('git', ['config', 'user.name', 'Local Person'], { cwd: repo })
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    await fs.writeFile(path.join(clone, 'a.txt'), 'changed\n')
    await run('git', ['commit', '-q', '-am', 'change'], { cwd: clone })
    expect((await run('git', ['log', '-1', '--format=%ae %an'], { cwd: clone })).stdout.trim()).toBe('local@example.invalid Local Person')
  })

  it("writes the clone's files with the checkout's core.autocrlf and core.eol", async () => {
    const { repo, outside, clone, clone2 } = await setup()
    // Only the checkout's own config may decide: no global or system config (Git for Windows sets autocrlf there).
    const empty = path.join(outside, 'empty.gitconfig')
    await fs.writeFile(empty, '')
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM }
    process.env.GIT_CONFIG_GLOBAL = empty
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    try {
      await run('git', ['config', 'core.autocrlf', 'true'], { cwd: repo })
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/crlf' })
      expect(await fs.readFile(path.join(clone, 'a.txt'), 'utf8')).toBe('a\r\n')

      await run('git', ['config', 'core.autocrlf', 'false'], { cwd: repo })
      await run('git', ['config', 'core.eol', 'crlf'], { cwd: repo })
      await write(repo, '.gitattributes', '*.txt text\n')
      await run('git', ['add', '.gitattributes'], { cwd: repo })
      await run('git', [...commitArgs, '-m', 'attributes'], { cwd: repo })
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone2, branch: 'sennit/eol' })
      expect(await fs.readFile(path.join(clone2, 'a.txt'), 'utf8')).toBe('a\r\n')
    } finally {
      for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('takes the identity the checkout resolves through an includeIf, though the clone lives elsewhere', async () => {
    const { repo, outside, clone } = await setup()
    const work = path.join(outside, 'work.gitconfig')
    const global = path.join(outside, 'global.gitconfig')
    await fs.writeFile(work, '[user]\n\temail = work@corp.example\n\tname = Work Person\n')
    const gitPath = (p: string) => p.split(path.sep).join('/')
    await fs.writeFile(global, `[includeIf "gitdir:${gitPath(repo)}/"]\n\tpath = ${gitPath(work)}\n`)
    const saved = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = global // the person's global config, for every git call (production inherits it)
    try {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      await fs.writeFile(path.join(clone, 'a.txt'), 'changed\n')
      await run('git', ['commit', '-q', '-am', 'change'], { cwd: clone })
      expect((await run('git', ['log', '-1', '--format=%ae'], { cwd: clone })).stdout.trim()).toBe('work@corp.example')
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = saved
    }
  })

  it('finds the subfolder when the project is reached through a link', async () => {
    const { repo, outside, clone } = await setup()
    const link = path.join(outside, 'link')
    try {
      await fs.symlink(repo, link, 'junction')
    } catch (err) {
      console.warn(`skipped: could not make a link (${(err as Error).message})`)
      return
    }
    try {
      // The git root is git's real path; the project path the person added goes through the link.
      const info = await git.createClone({ projectPath: path.join(link, 'pkg'), gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      expect(info.sessionCwd).toBe(path.join(clone, 'pkg'))
    } finally {
      await fs.unlink(link)
    }
  })

  it('refuses a project folder outside the git root, before making anything', async () => {
    const { repo, outside, clone } = await setup()
    await expect(git.createClone({ projectPath: outside, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' }))
      .rejects.toThrow(/is not inside its git root/)
    expect(await exists(clone)).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv'], { cwd: repo })).stdout.trim()).toBe('')
  })

  it('refuses an existing branch or folder', async () => {
    const { repo, clone, clone2 } = await setup()
    await run('git', ['branch', 'sennit/csv'], { cwd: repo })
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })).rejects.toThrow(CloneExists)
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })).rejects.toThrow(/sennit\/csv/)
    await fs.mkdir(clone2, { recursive: true })
    await fs.writeFile(path.join(clone2, 'keep.txt'), 'mine\n')
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone2, branch: 'sennit/other' })).rejects.toThrow(/already exists/)
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone2, branch: 'sennit/other' })).rejects.toThrow(CloneExists)
    expect(await exists(clone)).toBe(false)
    expect(await fs.readdir(clone2)).toEqual(['keep.txt'])
  })

  it('copies ignored files that .worktreeinclude names, never tracked ones', async () => {
    const { repo, clone } = await setup()
    await fs.writeFile(path.join(repo, '.worktreeinclude'), '*.env\r\na.txt\r\n**/config.json\r\n**/.claude/skills/*.md\r\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    await fs.writeFile(path.join(clone, 'a.txt'), 'edited in clone\n')
    expect((await git.copyIncludes(repo, clone)).sort()).toEqual(['.claude/skills/s.md', 'x.env'])
    expect(await fs.readFile(path.join(clone, 'x.env'), 'utf8')).toBe('SECRET=1\n')
    await expect(fs.access(path.join(clone, 'x.env'), fs.constants.W_OK)).rejects.toThrow() // single files are read-only
    expect(await fs.readFile(path.join(clone, '.claude', 'skills', 's.md'), 'utf8')).toBe('# skill\n')
    expect(await exists(path.join(clone, 'node_modules'))).toBe(false)
    expect(await fs.readFile(path.join(clone, 'a.txt'), 'utf8')).toBe('edited in clone\n')
  })

  it('leaves a symlinked include writable at its source', async (ctx) => {
    const { repo, outside, clone } = await setup()
    await fs.writeFile(path.join(repo, '.worktreeinclude'), '*.env\n')
    const target = path.join(outside, 'real-secret')
    await fs.writeFile(target, 'S=1\n')
    await fs.rm(path.join(repo, 'x.env'))
    try {
      await fs.symlink(target, path.join(repo, 'x.env'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw err
    }
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, clone)).toEqual(['x.env'])
    await fs.access(target, fs.constants.W_OK)
  })

  it('copies a whole ignored directory the include names', async () => {
    const { repo, clone } = await setup()
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'node_modules/\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, clone)).toEqual(['node_modules/'])
    expect(await fs.readFile(path.join(clone, 'node_modules', 'p', 'config.json'), 'utf8')).toBe('{}\n')
    await fs.access(path.join(clone, 'node_modules', 'p', 'config.json'), fs.constants.W_OK) // whole directories stay writable
  })

  it('copies nothing without a .worktreeinclude', async () => {
    const { repo, clone } = await setup()
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, clone)).toEqual([])
  })

  it('isClean and head see commits and edits', async () => {
    const { repo } = await setup()
    const before = await git.head(repo)
    expect(before).toMatch(/^[0-9a-f]{40}$/)
    expect(await git.isClean(repo)).toBe(true)
    await write(repo, 'a.txt', 'changed\n')
    expect(await git.isClean(repo)).toBe(false)
    await run('git', [...commitArgs, '-am', 'change'], { cwd: repo })
    expect(await git.isClean(repo)).toBe(true)
    expect(await git.head(repo)).not.toBe(before)
  })

  it('diffs two commits, with renames', async () => {
    const { repo } = await setup()
    const from = await git.head(repo)
    await run('git', ['mv', 'pkg/b.txt', 'pkg/renamed.txt'], { cwd: repo })
    await write(repo, 'a.txt', 'a\nmore\n')
    await run('git', [...commitArgs, '-am', 'change'], { cwd: repo })
    const d = await git.diff(repo, from, await git.head(repo))
    expect(d).toContain('+more')
    expect(d).toContain('rename from pkg/b.txt')
    await expect(git.diff(repo, from, 'nope')).rejects.toThrow(/nope/)
  })

  it('removeClone deletes a clone with a read-only include and pack files; a missing one is fine', async () => {
    const { repo, clone } = await setup()
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'x.env\nnode_modules/\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    await git.copyIncludes(repo, clone)
    await run('git', ['gc', '-q'], { cwd: clone })
    await git.removeClone(clone)
    expect(await exists(clone)).toBe(false)
    await expect(git.removeClone(clone)).resolves.toBeUndefined()
  })

  it("removeClone leaves the checkout's shared object files as they were", async (ctx) => {
    const { repo, clone } = await setup()
    await run('git', ['gc', '-q'], { cwd: repo }) // a pack, plus a loose object below
    await write(repo, 'loose.txt', 'loose\n')
    await run('git', ['add', 'loose.txt'], { cwd: repo })
    await run('git', [...commitArgs, '-m', 'loose'], { cwd: repo })
    const files: string[] = []
    const walk = async (dir: string) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(path.join(dir, e.name))
        else files.push(path.join(dir, e.name))
      }
    }
    await walk(path.join(repo, '.git', 'objects'))
    const modes = async () => Promise.all(files.map(async (f) => (await fs.stat(f)).mode))
    const before = await modes()
    expect(files.some((f) => f.endsWith('.pack'))).toBe(true)
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    await git.removeClone(clone)
    expect(await exists(clone)).toBe(false)
    if (process.platform === 'win32') return ctx.skip() // Windows can't delete a read-only file without clearing the shared flag
    expect(await modes()).toEqual(before)
  })

  describe('before removal, modes change only where they must', () => {
    const writable = async (p: string) => ((await fs.stat(p)).mode & 0o200) !== 0
    async function tree(outside: string) {
      const root = path.join(outside, 'tree')
      await fs.mkdir(path.join(root, 'sub'), { recursive: true })
      await fs.writeFile(path.join(root, 'sub', 'ro.txt'), 'r\n')
      await fs.writeFile(path.join(root, 'rw.txt'), 'w\n')
      await fs.chmod(path.join(root, 'sub', 'ro.txt'), 0o444)
      return root
    }

    it('on POSIX, files are never touched (they may be hardlinked to the checkout); directories become owner-writable', async () => {
      const { outside } = await setup()
      const root = await tree(outside)
      const rwMode = (await fs.stat(path.join(root, 'rw.txt'))).mode
      await makeDeletable(root, 'linux')
      expect(await writable(path.join(root, 'sub', 'ro.txt'))).toBe(false)
      expect((await fs.stat(path.join(root, 'rw.txt'))).mode).toBe(rwMode)
      expect(await writable(path.join(root, 'sub'))).toBe(true)
    })

    it('on Windows, only read-only files are made writable', async () => {
      const { outside } = await setup()
      const root = await tree(outside)
      const rwMode = (await fs.stat(path.join(root, 'rw.txt'))).mode
      await makeDeletable(root, 'win32')
      expect(await writable(path.join(root, 'sub', 'ro.txt'))).toBe(true)
      expect((await fs.stat(path.join(root, 'rw.txt'))).mode).toBe(rwMode) // a writable file is left exactly as it was
    })
  })

  it('removes the clone when creating it fails after the clone started', async () => {
    const { repo, clone } = await setup()
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'bad..name' })).rejects.toThrow()
    expect(await exists(clone)).toBe(false)
  })

  it('countCommits counts the commits between two', async () => {
    const { repo, clone } = await setup()
    const info = await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
    expect(await git.countCommits(clone, info.baseCommit, 'HEAD')).toBe(0)
    for (const n of ['one', 'two']) {
      await fs.writeFile(path.join(clone, 'a.txt'), `${n}\n`)
      await run('git', [...commitArgs, '-am', n], { cwd: clone })
    }
    expect(await git.countCommits(clone, info.baseCommit, 'HEAD')).toBe(2)
  })

  describe('pushBack', () => {
    async function commitInClone(clone: string, text: string) {
      await fs.writeFile(path.join(clone, 'a.txt'), text)
      await run('git', [...commitArgs, '-am', text], { cwd: clone })
      return git.head(clone)
    }
    const refOf = async (repo: string, branch: string) => (await run('git', ['rev-parse', `refs/heads/${branch}`], { cwd: repo })).stdout.trim()

    it('creates the branch in the repo, then fast-forwards it', async () => {
      const { repo, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const first = await commitInClone(clone, 'one\n')
      await git.pushBack({ clonePath: clone, gitRoot: repo, commit: first, branch: 'sennit/csv' })
      expect(await refOf(repo, 'sennit/csv')).toBe(first)
      const second = await commitInClone(clone, 'two\n')
      await git.pushBack({ clonePath: clone, gitRoot: repo, commit: second, branch: 'sennit/csv' })
      expect(await refOf(repo, 'sennit/csv')).toBe(second)
      expect(await currentBranch(repo)).toBe('main')
    })

    it('is refused while the repo has the branch checked out', async () => {
      const { repo, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const commit = await commitInClone(clone, 'one\n')
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      const err = await git.pushBack({ clonePath: clone, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('checked out')
    })

    it('is refused while a worktree of the checkout has the branch, even when git would update it there', async () => {
      const { repo, outside, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const commit = await commitInClone(clone, 'one\n')
      await run('git', ['config', 'receive.denyCurrentBranch', 'updateInstead'], { cwd: repo })
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      const before = await refOf(repo, 'sennit/csv')
      const err = await git.pushBack({ clonePath: clone, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('checked out')
      expect(await refOf(repo, 'sennit/csv')).toBe(before)
      expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('a\n')

      await run('git', ['checkout', '-q', 'main'], { cwd: repo })
      const linked = path.join(outside, 'linked')
      await run('git', ['worktree', 'add', '-q', linked, 'sennit/csv'], { cwd: repo })
      const again = await git.pushBack({ clonePath: clone, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(again).toBeInstanceOf(PushRefused)
      expect((again as Error).message).toContain('checked out')
    })

    it("is refused, naming the folder, when the checkout is gone or isn't a repository", async () => {
      const { repo, outside, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const commit = await commitInClone(clone, 'one\n')
      for (const gone of [path.join(outside, 'moved-away'), await fs.mkdtemp(path.join(outside, 'plain-'))]) {
        const err = await git.pushBack({ clonePath: clone, gitRoot: gone, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
        expect(err).toBeInstanceOf(PushRefused)
        expect((err as Error).message).toBe(`Sennit can't find your project folder at ${gone}. If it moved, update the project in Sennit, then push again.`)
      }
    })

    it("says git couldn't be run, not that the folder is gone, when git itself is missing", async () => {
      const { repo, outside, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const commit = await commitInClone(clone, 'one\n')
      const saved = process.env.PATH
      process.env.PATH = path.join(outside, 'no-programs-here')
      try {
        const err = await git.pushBack({ clonePath: clone, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
        expect((err as Error).message).toBe("Sennit couldn't run git. Check that git is installed and on your PATH, then push again.")
      } finally {
        process.env.PATH = saved
      }
    })

    it("is refused when the repo's branch has commits of its own", async () => {
      const { repo, clone } = await setup()
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: clone, branch: 'sennit/csv' })
      const commit = await commitInClone(clone, 'one\n')
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      await write(repo, 'mine.txt', 'mine\n')
      await run('git', ['add', '.'], { cwd: repo })
      await run('git', [...commitArgs, '-m', 'mine'], { cwd: repo })
      const mine = await git.head(repo)
      await run('git', ['checkout', '-q', 'main'], { cwd: repo })
      const err = await git.pushBack({ clonePath: clone, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('never overwrites')
      expect(await refOf(repo, 'sennit/csv')).toBe(mine)
    })
  })

  it('runSetup reports output and failure', async () => {
    const { repo } = await setup()
    expect(await git.runSetup('node -e "console.log(42)"', repo).done).toEqual({ ok: true, output: expect.stringContaining('42') })
    const failed = await git.runSetup('node -e "console.error(7); process.exit(3)"', repo).done
    expect(failed.ok).toBe(false)
    expect(failed.output).toContain('7')
    expect(failed.output.trimEnd().split('\n').pop()).toMatch(/3/)
  })

  it('runSetup keeps only the tail of long output', async () => {
    const { repo } = await setup()
    const r = await git.runSetup('node -e "process.stdout.write(\'x\'.repeat(100000)); console.log(\'END\')"', repo).done
    expect(r.ok).toBe(true)
    expect(r.output.length).toBeLessThanOrEqual(64_000)
    expect(r.output).toContain('END')
  })

  it('runSetup times out', async () => {
    const { repo } = await setup()
    // 1 ms: whenever the timer fires, the run is stopped and says why; nothing here depends on how long that takes.
    const timed = await git.runSetup('node -e "setTimeout(() => {}, 60000)"', repo, { timeoutMs: 1 }).done
    expect(timed.ok).toBe(false)
    expect(timed.output.trimEnd().split('\n').pop()).toMatch(/timed out/)
  })

  it('cancel after started kills the setup command', async () => {
    const { repo } = await setup()
    const killed: number[] = []
    const s = git.runSetup('node -e "setTimeout(() => {}, 60000)"', repo, { killTree: async (pid) => { killed.push(pid); await killTree(pid) } })
    const pid = await s.started
    expect(pid).toBeGreaterThan(0)
    s.cancel()
    const cancelled = await s.done
    expect(killed).toEqual([pid])
    expect(cancelled.ok).toBe(false)
    expect(cancelled.output.trimEnd().split('\n').pop()).toMatch(/cancel/)
  })

  it('a cancelled setup is done only once its kill has finished and what it started is gone', async () => {
    const { repo } = await setup()
    const events: string[] = []
    // The shell's pipes close as soon as the node it started exits, before anything has reaped that node.
    const s = git.runSetup('node -e "require(\'fs\').writeFileSync(\'setup.pid\', String(process.pid)); setTimeout(() => {}, 60000)"', repo, {
      killTree: async (pid) => { await killTree(pid); events.push('kill finished') },
    })
    void s.done.then(() => events.push('done'))
    await s.started
    const pid = Number(await waitFor(async () => {
      const text = await fs.readFile(path.join(repo, 'setup.pid'), 'utf8').catch(() => '')
      return text === '' ? undefined : text
    }, 'the setup to start'))
    s.cancel()
    await s.done
    expect(events).toEqual(['kill finished', 'done'])
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('runSetup stops waiting for the child once the kill grace has passed', async () => {
    const { repo } = await setup()
    let pid: number | undefined
    // A kill that returns but never takes effect: the child's 'close' never comes, so only the grace timer can end the run.
    const ineffectiveKill = async (p: number) => { pid = p }
    const timed = await git.runSetup('node -e "setTimeout(() => {}, 60000)"', repo, { timeoutMs: 50, killGraceMs: 50, killTree: ineffectiveKill }).done
    try {
      expect(pid).toBeDefined()
      expect(timed.ok).toBe(false)
      expect(timed.output.trimEnd().split('\n').pop()).toMatch(/timed out/)
    } finally {
      if (pid !== undefined) await killTree(pid)
    }
  })

  describe('linking', () => {
    const ident = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
    async function cloneOf(repo: string, dir: string, branch: string) {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: dir, branch })
      await run('git', ['config', 'user.name', 't'], { cwd: dir })
      await run('git', ['config', 'user.email', 't@example.invalid'], { cwd: dir })
    }
    async function commitIn(dir: string, rel: string, text: string) {
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
      await fs.writeFile(path.join(dir, rel), text)
      await run('git', ['add', '.'], { cwd: dir })
      await run('git', [...ident, 'commit', '-q', '-m', 'c'], { cwd: dir })
      return git.head(dir)
    }

    it('stackMerge works in a clone of a checkout with only a local identity', async () => {
      const { repo, clone, clone2 } = await setup()
      await run('git', ['config', 'user.name', 'Test'], { cwd: repo })
      await run('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
      for (const [dir, branch] of [[clone, 'up'], [clone2, 'dep']]) await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: dir, branch })
      const upCommit = await commitIn(clone, 'a2.txt', 'up\n')
      await commitIn(clone2, 'own.txt', 'own\n')
      expect(await git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' })).toEqual({ ok: true })
    })

    it('snapshots a commit read-only, and reuses it', async () => {
      const { repo, outside } = await setup()
      const commit = await git.head(repo)
      const dir = path.join(outside, 'snap')
      expect(await git.snapshot({ source: repo, commit, dir })).toBe(dir)
      expect((await fs.readFile(path.join(dir, 'pkg', 'b.txt'), 'utf8')).trim()).toBe('b') // autocrlf may add a CR
      await expect(fs.access(path.join(dir, 'a.txt'), fs.constants.W_OK)).rejects.toBeDefined()
      const before = (await fs.stat(path.join(dir, '.git'))).mtimeMs
      await git.snapshot({ source: repo, commit, dir })
      expect((await fs.stat(path.join(dir, '.git'))).mtimeMs).toBe(before)
      await git.removeSnapshot(dir)
      expect(await exists(dir)).toBe(false)
    })

    it('stack-merges an upstream commit as a merge commit', async () => {
      const { repo, clone, clone2 } = await setup()
      await cloneOf(repo, clone, 'up')
      await cloneOf(repo, clone2, 'dep')
      const upCommit = await commitIn(clone, 'a2.txt', 'up\n')
      await commitIn(clone2, 'own.txt', 'own\n')
      expect(await git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' })).toEqual({ ok: true })
      expect(await fs.readFile(path.join(clone2, 'a2.txt'), 'utf8')).toBe('up\n')
      const parents = (await run('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd: clone2 })).stdout.trim().split(' ')
      expect(parents).toHaveLength(3) // a merge commit
    })

    it('a stack-merge of an already merged commit makes no new commit', async () => {
      const { repo, clone, clone2 } = await setup()
      await cloneOf(repo, clone, 'up')
      await cloneOf(repo, clone2, 'dep')
      const upCommit = await commitIn(clone, 'a2.txt', 'up\n')
      await commitIn(clone2, 'own.txt', 'own\n')
      expect(await git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' })).toEqual({ ok: true })
      const head = await git.head(clone2)
      expect(await git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' })).toEqual({ ok: true })
      expect(await git.head(clone2)).toBe(head) // already merged: no new commit
    })

    it('reports a stack-merge conflict without leaving a merge', async () => {
      const { repo, clone, clone2 } = await setup()
      await cloneOf(repo, clone, 'up')
      await cloneOf(repo, clone2, 'dep')
      const up2 = await commitIn(clone, 'b.txt', 'one\n')
      await commitIn(clone2, 'b.txt', 'two\n')
      expect(await git.stackMerge({ clonePath: clone2, source: clone, commit: up2, message: 'Merge up 2' })).toEqual({ ok: false, files: ['b.txt'] })
      expect(await git.isClean(clone2)).toBe(true)
    })

    it('throws on a merge that fails without a conflict, and leaves no merge behind', async () => {
      const { repo, clone, clone2 } = await setup()
      await cloneOf(repo, clone, 'up')
      await cloneOf(repo, clone2, 'dep')
      const upCommit = await commitIn(clone, 'new.txt', 'up\n')
      await fs.writeFile(path.join(clone2, 'new.txt'), 'mine\n') // untracked: the merge would overwrite it
      const head = await git.head(clone2)
      await expect(git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' })).rejects.toThrow(/untracked|overwritten/)
      expect(await git.head(clone2)).toBe(head)
      expect(await exists(path.join(clone2, '.git', 'MERGE_HEAD'))).toBe(false)
      expect(await fs.readFile(path.join(clone2, 'new.txt'), 'utf8')).toBe('mine\n')
    })

    it('says so when it cannot undo a conflicted merge', async () => {
      const { repo, clone, clone2 } = await setup()
      await cloneOf(repo, clone, 'up')
      await cloneOf(repo, clone2, 'dep')
      const upCommit = await commitIn(clone, 'b.txt', 'one\n')
      await commitIn(clone2, 'b.txt', 'two\n')
      failAbort.on = true
      try {
        await expect(git.stackMerge({ clonePath: clone2, source: clone, commit: upCommit, message: 'Merge up' }))
          .rejects.toThrow(/conflicted in b\.txt.*Sennit couldn't undo the merge: fatal: abort broke/)
      } finally {
        failAbort.on = false
      }
    })

    it('tells whether one commit is an ancestor of another', async () => {
      const { repo } = await setup()
      const base = await git.head(repo)
      const next = await commitIn(repo, 'anc.txt', 'x\n')
      expect(await git.isAncestor(repo, base, next)).toBe(true)
      expect(await git.isAncestor(repo, next, next)).toBe(true)
      expect(await git.isAncestor(repo, next, base)).toBe(false)
    })

    it('finds a committed local path in either slash style', async () => {
      const { repo } = await setup()
      const base = await git.head(repo)
      await commitIn(repo, 'go.work', 'use C:\\Users\\x\\.sennit\\snapshots\\f\\abc\n')
      const hit = await git.findPaths(repo, base, 'HEAD', ['C:/Users/x/.sennit', 'C:\\Users\\x\\.sennit'])
      expect(hit).toBeDefined()
      expect(await git.findPaths(repo, base, 'HEAD', ['C:/Nope/x'])).toBeUndefined()
      const lower = ['c:/users/x/.sennit', 'c:\\users\\x\\.sennit']
      if (process.platform === 'win32') expect(await git.findPaths(repo, base, 'HEAD', lower)).toBeDefined()
      else expect(await git.findPaths(repo, base, 'HEAD', lower)).toBeUndefined()
    })

    it('searches only the net change: a path a later commit takes out is not found', async () => {
      const { repo } = await setup()
      const base = await git.head(repo)
      await commitIn(repo, 'go.work', 'use C:/Users/x/.sennit/snapshots/f/abc\n')
      await commitIn(repo, 'go.work', 'use ../other\n')
      expect(await git.findPaths(repo, base, 'HEAD', ['C:/Users/x/.sennit'])).toBeUndefined()
    })

    it('a search git cannot run finds nothing instead of throwing', async () => {
      const { repo } = await setup()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await git.findPaths(repo, 'no-such-commit', 'HEAD', ['x'])).toBeUndefined()
      expect(err).toHaveBeenCalledOnce()
      err.mockRestore()
    })

    it('lists changed files', async () => {
      const { repo } = await setup()
      const base = await git.head(repo)
      await commitIn(repo, 'new.txt', 'n\n')
      expect(await git.changedFiles(repo, base, 'HEAD')).toEqual(['new.txt'])
    })

    it('excludes untracked link files and refuses tracked ones', async () => {
      const { repo, outside, clone } = await setup()
      await cloneOf(repo, clone, 'ex')
      await git.excludeLocal(clone, ['go.work'])
      await git.excludeLocal(clone, ['go.work'])
      await fs.writeFile(path.join(clone, 'go.work'), 'use ../x\n')
      expect(await git.isClean(clone)).toBe(true)
      const exclude = await fs.readFile(path.join(clone, '.git', 'info', 'exclude'), 'utf8')
      expect(exclude.split(/\r?\n/).filter((l) => l === '/go.work')).toHaveLength(1)
      await expect(git.excludeLocal(clone, ['a.txt'])).rejects.toThrow('a.txt is tracked by git')
      await expect(git.excludeLocal(clone, ['../x'])).rejects.toThrow('../x is outside the clone.')
    })

    it('escapes gitignore pattern characters, so only the named file is excluded', async () => {
      const { repo, clone } = await setup()
      await cloneOf(repo, clone, 'ex2')
      await git.excludeLocal(clone, ['a[1].txt', '#n', '!b'])
      for (const f of ['a[1].txt', 'a1.txt', '#n', '!b']) await fs.writeFile(path.join(clone, f), 'x\n')
      const status = (await run('git', ['status', '--porcelain', '-uall'], { cwd: clone })).stdout
      expect(status).toContain('a1.txt')
      expect(status).not.toContain('a[1].txt')
      expect(status).not.toContain('#n')
      expect(status).not.toContain('!b')
    })

    it('resolves paths against a base folder and quotes them as given', async () => {
      const { repo, outside, clone } = await setup()
      await cloneOf(repo, clone, 'ex3')
      const sub = path.join(clone, 'pkg')
      await expect(git.excludeLocal(clone, ['b.txt'], sub)).rejects.toThrow(/^b\.txt is tracked/)
      await expect(git.excludeLocal(clone, ['../../x'], sub)).rejects.toThrow(/^\.\.\/\.\.\/x is outside the clone\.$/)
      await git.excludeLocal(clone, ['go.work'], sub)
      await fs.writeFile(path.join(sub, 'go.work'), 'use ../x\n')
      expect(await git.isClean(clone)).toBe(true)
    })

    it('finds a submodule by its URL, and reads the remote', async () => {
      const { repo, clone } = await setup()
      await cloneOf(repo, clone, 'sm')
      await fs.writeFile(path.join(clone, '.gitmodules'), '[submodule "lib"]\n\tpath = vendor/lib\n\turl = git@github.com:org/lib.git\n')
      expect(await git.submodulePathFor(clone, 'https://github.com/org/lib')).toBe('vendor/lib')
      expect(await git.submodulePathFor(clone, 'https://github.com/org/other')).toBeUndefined()
      expect(await git.submodulePathFor(repo, 'https://github.com/org/lib')).toBeUndefined() // no .gitmodules
      expect(await git.remoteUrl(clone)).toBeDefined()
      expect(await git.remoteUrl(repo)).toBeUndefined()
    })
  })
})
