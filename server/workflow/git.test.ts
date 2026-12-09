import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CloneExists, git, makeDeletable, PushRefused } from './git.ts'

const run = promisify(execFile)
const commitArgs = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q']

let repo: string
let outside: string
let wt: string
let wt2: string

async function write(rel: string, text: string) {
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

beforeEach(async () => {
  repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-git-repo-')))
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-git-clone-')))
  wt = path.join(outside, 'clones', 'csv')
  wt2 = path.join(outside, 'clones', 'other')
  await run('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  await run('git', ['config', 'core.autocrlf', 'false'], { cwd: repo }) // byte-exact checkouts on Windows too
  await write('a.txt', 'a\n')
  await write('pkg/b.txt', 'b\n')
  await write('.gitignore', '*.env\nnode_modules/\n.claude/\n')
  await run('git', ['add', '.'], { cwd: repo })
  await run('git', [...commitArgs, '-m', 'init'], { cwd: repo })
  await write('x.env', 'SECRET=1\n')
  await write('node_modules/p/config.json', '{}\n')
  await write('.claude/skills/s.md', '# skill\n')
})

afterEach(async () => {
  await git.removeClone(repo)
  await git.removeClone(outside)
})

describe('git', () => {
  it('clones the repo on a new branch from HEAD, in the matching subfolder', async () => {
    const info = await git.createClone({ projectPath: path.join(repo, 'pkg'), gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    expect(info).toEqual({ branch: 'sennit/csv', path: wt, sessionCwd: path.join(wt, 'pkg'), baseCommit: await git.head(repo) })
    expect(await currentBranch(repo)).toBe('main') // the project's checkout is untouched
    expect(await currentBranch(wt)).toBe('sennit/csv')
    expect(await fs.readFile(path.join(wt, 'pkg', 'b.txt'), 'utf8')).toBe('b\n')
    expect(await git.isClean(repo)).toBe(true)
    expect((await run('git', ['config', 'remote.origin.pushurl'], { cwd: wt })).stdout.trim()).toBe('sennit-blocks-pushes-from-this-clone')
  })

  it('a plain git push in the clone fails', async () => {
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    await expect(run('git', ['push'], { cwd: wt })).rejects.toThrow()
    await expect(run('git', ['push', 'origin', 'sennit/csv'], { cwd: wt })).rejects.toThrow()
    expect(await git.branchExists(repo, 'sennit/csv')).toBe(false)
  })

  it("copies the checkout's local config, so commits in the clone use it", async () => {
    await run('git', ['config', 'user.email', 'local@example.invalid'], { cwd: repo })
    await run('git', ['config', 'user.name', 'Local Person'], { cwd: repo })
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    await fs.writeFile(path.join(wt, 'a.txt'), 'changed\n')
    await run('git', ['commit', '-q', '-am', 'change'], { cwd: wt })
    expect((await run('git', ['log', '-1', '--format=%ae %an'], { cwd: wt })).stdout.trim()).toBe('local@example.invalid Local Person')
  })

  it('takes the identity the checkout resolves through an includeIf, though the clone lives elsewhere', async () => {
    const work = path.join(outside, 'work.gitconfig')
    const global = path.join(outside, 'global.gitconfig')
    await fs.writeFile(work, '[user]\n\temail = work@corp.example\n\tname = Work Person\n')
    const gitPath = (p: string) => p.split(path.sep).join('/')
    await fs.writeFile(global, `[includeIf "gitdir:${gitPath(repo)}/"]\n\tpath = ${gitPath(work)}\n`)
    const saved = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = global // the person's global config, for every git call (production inherits it)
    try {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      await fs.writeFile(path.join(wt, 'a.txt'), 'changed\n')
      await run('git', ['commit', '-q', '-am', 'change'], { cwd: wt })
      expect((await run('git', ['log', '-1', '--format=%ae'], { cwd: wt })).stdout.trim()).toBe('work@corp.example')
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = saved
    }
  })

  it('finds the subfolder when the project is reached through a link', async () => {
    const link = path.join(outside, 'link')
    try {
      await fs.symlink(repo, link, 'junction')
    } catch (err) {
      console.warn(`skipped: could not make a link (${(err as Error).message})`)
      return
    }
    try {
      // The git root is git's real path; the project path the person added goes through the link.
      const info = await git.createClone({ projectPath: path.join(link, 'pkg'), gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      expect(info.sessionCwd).toBe(path.join(wt, 'pkg'))
    } finally {
      await fs.unlink(link)
    }
  })

  it('refuses a project folder outside the git root, before making anything', async () => {
    await expect(git.createClone({ projectPath: outside, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' }))
      .rejects.toThrow(/is not inside its git root/)
    expect(await exists(wt)).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv'], { cwd: repo })).stdout.trim()).toBe('')
  })

  it('refuses an existing branch or folder', async () => {
    await run('git', ['branch', 'sennit/csv'], { cwd: repo })
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })).rejects.toThrow(CloneExists)
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })).rejects.toThrow(/sennit\/csv/)
    await fs.mkdir(wt2, { recursive: true })
    await fs.writeFile(path.join(wt2, 'keep.txt'), 'mine\n')
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt2, branch: 'sennit/other' })).rejects.toThrow(/already exists/)
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt2, branch: 'sennit/other' })).rejects.toThrow(CloneExists)
    expect(await exists(wt)).toBe(false)
    expect(await fs.readdir(wt2)).toEqual(['keep.txt'])
  })

  it('copies ignored files that .worktreeinclude names, never tracked ones', async () => {
    await fs.writeFile(path.join(repo, '.worktreeinclude'), '*.env\r\na.txt\r\n**/config.json\r\n**/.claude/skills/*.md\r\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    await fs.writeFile(path.join(wt, 'a.txt'), 'edited in clone\n')
    expect((await git.copyIncludes(repo, wt)).sort()).toEqual(['.claude/skills/s.md', 'x.env'])
    expect(await fs.readFile(path.join(wt, 'x.env'), 'utf8')).toBe('SECRET=1\n')
    await expect(fs.access(path.join(wt, 'x.env'), fs.constants.W_OK)).rejects.toThrow() // single files are read-only
    expect(await fs.readFile(path.join(wt, '.claude', 'skills', 's.md'), 'utf8')).toBe('# skill\n')
    expect(await exists(path.join(wt, 'node_modules'))).toBe(false)
    expect(await fs.readFile(path.join(wt, 'a.txt'), 'utf8')).toBe('edited in clone\n')
  })

  it('leaves a symlinked include writable at its source', async (ctx) => {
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
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, wt)).toEqual(['x.env'])
    await fs.access(target, fs.constants.W_OK)
  })

  it('copies a whole ignored directory the include names', async () => {
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'node_modules/\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, wt)).toEqual(['node_modules/'])
    expect(await fs.readFile(path.join(wt, 'node_modules', 'p', 'config.json'), 'utf8')).toBe('{}\n')
    await fs.access(path.join(wt, 'node_modules', 'p', 'config.json'), fs.constants.W_OK) // whole directories stay writable
  })

  it('copies nothing without a .worktreeinclude', async () => {
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, wt)).toEqual([])
  })

  it('isClean and head see commits and edits', async () => {
    const before = await git.head(repo)
    expect(before).toMatch(/^[0-9a-f]{40}$/)
    expect(await git.isClean(repo)).toBe(true)
    await write('a.txt', 'changed\n')
    expect(await git.isClean(repo)).toBe(false)
    await run('git', [...commitArgs, '-am', 'change'], { cwd: repo })
    expect(await git.isClean(repo)).toBe(true)
    expect(await git.head(repo)).not.toBe(before)
  })

  it('diffs two commits, with renames', async () => {
    const from = await git.head(repo)
    await run('git', ['mv', 'pkg/b.txt', 'pkg/renamed.txt'], { cwd: repo })
    await write('a.txt', 'a\nmore\n')
    await run('git', [...commitArgs, '-am', 'change'], { cwd: repo })
    const d = await git.diff(repo, from, await git.head(repo))
    expect(d).toContain('+more')
    expect(d).toContain('rename from pkg/b.txt')
    await expect(git.diff(repo, from, 'nope')).rejects.toThrow(/nope/)
  })

  it('removeClone deletes a clone with a read-only include and pack files; a missing one is fine', async () => {
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'x.env\nnode_modules/\n')
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    await git.copyIncludes(repo, wt)
    await run('git', ['gc', '-q'], { cwd: wt })
    await git.removeClone(wt)
    expect(await exists(wt)).toBe(false)
    await expect(git.removeClone(wt)).resolves.toBeUndefined()
  })

  it("removeClone leaves the checkout's shared object files as they were", async (ctx) => {
    await run('git', ['gc', '-q'], { cwd: repo }) // a pack, plus a loose object below
    await write('loose.txt', 'loose\n')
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
    await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    await git.removeClone(wt)
    expect(await exists(wt)).toBe(false)
    if (process.platform === 'win32') return ctx.skip() // Windows can't delete a read-only file without clearing the shared flag
    expect(await modes()).toEqual(before)
  })

  describe('before removal, modes change only where they must', () => {
    const writable = async (p: string) => ((await fs.stat(p)).mode & 0o200) !== 0
    async function tree() {
      const root = path.join(outside, 'tree')
      await fs.mkdir(path.join(root, 'sub'), { recursive: true })
      await fs.writeFile(path.join(root, 'sub', 'ro.txt'), 'r\n')
      await fs.writeFile(path.join(root, 'rw.txt'), 'w\n')
      await fs.chmod(path.join(root, 'sub', 'ro.txt'), 0o444)
      return root
    }

    it('on POSIX, files are never touched (they may be hardlinked to the checkout); directories become owner-writable', async () => {
      const root = await tree()
      const rwMode = (await fs.stat(path.join(root, 'rw.txt'))).mode
      await makeDeletable(root, 'linux')
      expect(await writable(path.join(root, 'sub', 'ro.txt'))).toBe(false)
      expect((await fs.stat(path.join(root, 'rw.txt'))).mode).toBe(rwMode)
      expect(await writable(path.join(root, 'sub'))).toBe(true)
    })

    it('on Windows, only read-only files are made writable', async () => {
      const root = await tree()
      await makeDeletable(root, 'win32')
      expect(await writable(path.join(root, 'sub', 'ro.txt'))).toBe(true)
      expect(await writable(path.join(root, 'rw.txt'))).toBe(true)
    })
  })

  it('removes the clone when creating it fails after the clone started', async () => {
    await expect(git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'bad..name' })).rejects.toThrow()
    expect(await exists(wt)).toBe(false)
  })

  it('countCommits counts the commits between two', async () => {
    const info = await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
    expect(await git.countCommits(wt, info.baseCommit, 'HEAD')).toBe(0)
    for (const n of ['one', 'two']) {
      await fs.writeFile(path.join(wt, 'a.txt'), `${n}\n`)
      await run('git', [...commitArgs, '-am', n], { cwd: wt })
    }
    expect(await git.countCommits(wt, info.baseCommit, 'HEAD')).toBe(2)
  })

  describe('pushBack', () => {
    async function commitInClone(text: string) {
      await fs.writeFile(path.join(wt, 'a.txt'), text)
      await run('git', [...commitArgs, '-am', text], { cwd: wt })
      return git.head(wt)
    }
    const refOf = async (branch: string) => (await run('git', ['rev-parse', `refs/heads/${branch}`], { cwd: repo })).stdout.trim()

    it('creates the branch in the repo, then fast-forwards it', async () => {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      const first = await commitInClone('one\n')
      await git.pushBack({ clonePath: wt, gitRoot: repo, commit: first, branch: 'sennit/csv' })
      expect(await refOf('sennit/csv')).toBe(first)
      const second = await commitInClone('two\n')
      await git.pushBack({ clonePath: wt, gitRoot: repo, commit: second, branch: 'sennit/csv' })
      expect(await refOf('sennit/csv')).toBe(second)
      expect(await currentBranch(repo)).toBe('main')
    })

    it('is refused while the repo has the branch checked out', async () => {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      const commit = await commitInClone('one\n')
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      const err = await git.pushBack({ clonePath: wt, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('checked out')
    })

    it('is refused while a worktree of the checkout has the branch, even when git would update it there', async () => {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      const commit = await commitInClone('one\n')
      await run('git', ['config', 'receive.denyCurrentBranch', 'updateInstead'], { cwd: repo })
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      const before = await refOf('sennit/csv')
      const err = await git.pushBack({ clonePath: wt, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('checked out')
      expect(await refOf('sennit/csv')).toBe(before)
      expect(await fs.readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('a\n')

      await run('git', ['checkout', '-q', 'main'], { cwd: repo })
      const linked = path.join(outside, 'linked')
      await run('git', ['worktree', 'add', '-q', linked, 'sennit/csv'], { cwd: repo })
      const again = await git.pushBack({ clonePath: wt, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(again).toBeInstanceOf(PushRefused)
      expect((again as Error).message).toContain('checked out')
    })

    it("is refused, naming the folder, when the checkout is gone or isn't a repository", async () => {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      const commit = await commitInClone('one\n')
      for (const gone of [path.join(outside, 'moved-away'), await fs.mkdtemp(path.join(outside, 'plain-'))]) {
        const err = await git.pushBack({ clonePath: wt, gitRoot: gone, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
        expect(err).toBeInstanceOf(PushRefused)
        expect((err as Error).message).toBe(`Sennit can't find your project folder at ${gone}. If it moved, update the project in Sennit, then push again.`)
      }
    })

    it("is refused when the repo's branch has commits of its own", async () => {
      await git.createClone({ projectPath: repo, gitRoot: repo, clonePath: wt, branch: 'sennit/csv' })
      const commit = await commitInClone('one\n')
      await run('git', ['checkout', '-q', '-b', 'sennit/csv'], { cwd: repo })
      await write('mine.txt', 'mine\n')
      await run('git', ['add', '.'], { cwd: repo })
      await run('git', [...commitArgs, '-m', 'mine'], { cwd: repo })
      const mine = await git.head(repo)
      await run('git', ['checkout', '-q', 'main'], { cwd: repo })
      const err = await git.pushBack({ clonePath: wt, gitRoot: repo, commit, branch: 'sennit/csv' }).then(() => undefined, (e: unknown) => e)
      expect(err).toBeInstanceOf(PushRefused)
      expect((err as Error).message).toContain('never overwrites')
      expect(await refOf('sennit/csv')).toBe(mine)
    })
  })

  it('runSetup reports output and failure', async () => {
    expect(await git.runSetup('node -e "console.log(42)"', repo).done).toEqual({ ok: true, output: expect.stringContaining('42') })
    const failed = await git.runSetup('node -e "console.error(7); process.exit(3)"', repo).done
    expect(failed.ok).toBe(false)
    expect(failed.output).toContain('7')
    expect(failed.output.trimEnd().split('\n').pop()).toMatch(/3/)
  })

  it('runSetup keeps only the tail of long output', async () => {
    const r = await git.runSetup('node -e "process.stdout.write(\'x\'.repeat(100000)); console.log(\'END\')"', repo).done
    expect(r.ok).toBe(true)
    expect(r.output.length).toBeLessThanOrEqual(64_000)
    expect(r.output).toContain('END')
  })

  it('runSetup times out and can be cancelled', async () => {
    const slow = 'node -e "setTimeout(() => {}, 60000)"'
    const timed = await git.runSetup(slow, repo, { timeoutMs: 300 }).done
    expect(timed.ok).toBe(false)
    expect(timed.output.trimEnd().split('\n').pop()).toMatch(/timed out/)
    const s = git.runSetup(slow, repo)
    setTimeout(() => s.cancel(), 300)
    const cancelled = await s.done
    expect(cancelled.ok).toBe(false)
    expect(cancelled.output.trimEnd().split('\n').pop()).toMatch(/cancel/)
  }, 20_000)
})
