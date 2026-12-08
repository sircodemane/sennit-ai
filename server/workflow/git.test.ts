import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git, WorktreeExists } from './git.ts'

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
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-git-wt-')))
  wt = path.join(outside, 'worktrees', 'csv')
  wt2 = path.join(outside, 'worktrees', 'other')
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
  for (const w of [wt, wt2]) {
    if (await exists(w)) await run('git', ['worktree', 'remove', '--force', w], { cwd: repo }).catch(() => {})
  }
  await fs.rm(repo, { recursive: true, force: true })
  await fs.rm(outside, { recursive: true, force: true })
})

describe('git', () => {
  it('creates the branch and worktree from HEAD, in the matching subfolder', async () => {
    const info = await git.createWorktree({ projectPath: path.join(repo, 'pkg'), gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    expect(info).toEqual({ branch: 'sennit/csv', path: wt, sessionCwd: path.join(wt, 'pkg'), baseCommit: await git.head(repo) })
    expect(await currentBranch(repo)).toBe('main') // the project's checkout is untouched
    expect(await currentBranch(wt)).toBe('sennit/csv')
    expect(await fs.readFile(path.join(wt, 'pkg', 'b.txt'), 'utf8')).toBe('b\n')
    expect(await git.isClean(repo)).toBe(true)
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
      const info = await git.createWorktree({ projectPath: path.join(link, 'pkg'), gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
      expect(info.sessionCwd).toBe(path.join(wt, 'pkg'))
    } finally {
      await fs.unlink(link)
    }
  })

  it('refuses a project folder outside the git root, before making anything', async () => {
    await expect(git.createWorktree({ projectPath: outside, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' }))
      .rejects.toThrow(/is not inside its git root/)
    expect(await exists(wt)).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv'], { cwd: repo })).stdout.trim()).toBe('')
  })

  it('refuses an existing branch or folder', async () => {
    await run('git', ['branch', 'sennit/csv'], { cwd: repo })
    await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })).rejects.toThrow(WorktreeExists)
    await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })).rejects.toThrow(/sennit\/csv/)
    await fs.mkdir(wt2, { recursive: true })
    await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt2, branch: 'sennit/other' })).rejects.toThrow(/already exists/)
    await expect(git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt2, branch: 'sennit/other' })).rejects.toThrow(WorktreeExists)
    expect(await exists(wt)).toBe(false)
  })

  it('copies ignored files that .worktreeinclude names, never tracked ones', async () => {
    await fs.writeFile(path.join(repo, '.worktreeinclude'), '*.env\r\na.txt\r\n**/config.json\r\n**/.claude/skills/*.md\r\n')
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    await fs.writeFile(path.join(wt, 'a.txt'), 'edited in worktree\n')
    expect((await git.copyIncludes(repo, wt)).sort()).toEqual(['.claude/skills/s.md', 'x.env'])
    expect(await fs.readFile(path.join(wt, 'x.env'), 'utf8')).toBe('SECRET=1\n')
    expect(await fs.readFile(path.join(wt, '.claude', 'skills', 's.md'), 'utf8')).toBe('# skill\n')
    expect(await exists(path.join(wt, 'node_modules'))).toBe(false)
    expect(await fs.readFile(path.join(wt, 'a.txt'), 'utf8')).toBe('edited in worktree\n')
  })

  it('copies a whole ignored directory the include names', async () => {
    await fs.writeFile(path.join(repo, '.worktreeinclude'), 'node_modules/\n')
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    expect(await git.copyIncludes(repo, wt)).toEqual(['node_modules/'])
    expect(await fs.readFile(path.join(wt, 'node_modules', 'p', 'config.json'), 'utf8')).toBe('{}\n')
  })

  it('copies nothing without a .worktreeinclude', async () => {
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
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

  it('removes a clean worktree but not a dirty one', async () => {
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    await fs.writeFile(path.join(wt, 'a.txt'), 'dirty\n')
    await expect(git.removeWorktree(repo, wt)).rejects.toThrow(/modified or untracked/)
    await fs.writeFile(path.join(wt, 'a.txt'), 'a\n')
    await git.removeWorktree(repo, wt)
    expect(await exists(wt)).toBe(false)
  })

  it('removeWorktree with force removes a worktree with changes in it', async () => {
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    await fs.writeFile(path.join(wt, 'a.txt'), 'dirty\n')
    await fs.writeFile(path.join(wt, 'new.txt'), 'untracked\n')
    await git.removeWorktree(repo, wt, { force: true })
    expect(await exists(wt)).toBe(false)
  })

  it('deleteBranch deletes a branch; branchExists sees it', async () => {
    expect(await git.branchExists(repo, 'sennit/csv')).toBe(false)
    await git.createWorktree({ projectPath: repo, gitRoot: repo, worktreePath: wt, branch: 'sennit/csv' })
    await git.removeWorktree(repo, wt)
    expect(await git.branchExists(repo, 'sennit/csv')).toBe(true)
    await git.deleteBranch(repo, 'sennit/csv')
    expect(await git.branchExists(repo, 'sennit/csv')).toBe(false)
    expect((await run('git', ['branch', '--list', 'sennit/csv'], { cwd: repo })).stdout.trim()).toBe('')
    await expect(git.deleteBranch(repo, 'sennit/csv')).rejects.toThrow(/sennit\/csv/)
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
