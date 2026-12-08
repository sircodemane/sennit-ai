import { type ChildProcess, execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { WorktreeInfo } from '../../shared/workflow.ts'
import { killTree } from '../claude/kill-tree.ts'
import { parseIncludes } from './worktree-include.ts'

const execFileP = promisify(execFile)

export const SETUP_TIMEOUT_MS = 15 * 60_000
export const SETUP_OUTPUT_CHARS = 64_000 // keep the tail

const GIT_TIMEOUT_MS = 60_000
const WORKTREE_ADD_TIMEOUT_MS = 10 * 60_000
const GIT_MAX_BUFFER = 64 * 1024 * 1024
/** After a kill, how long to wait for the setup's pipes to close before reporting anyway. */
const KILL_GRACE_MS = 5_000

/** The feature's branch or worktree folder is already there; nothing was created. */
export class WorktreeExists extends Error {}

export type GitOps = {
  head(dir: string): Promise<string>
  /** `git status --porcelain` is empty. */
  isClean(dir: string): Promise<boolean>
  createWorktree(o: { projectPath: string; gitRoot: string; worktreePath: string; branch: string }): Promise<WorktreeInfo>
  /** Relative paths copied (directories end with '/'). */
  copyIncludes(gitRoot: string, worktreeRoot: string): Promise<string[]>
  runSetup(command: string, cwd: string, o?: { timeoutMs?: number }): { done: Promise<{ ok: boolean; output: string }>; cancel(): void }
  diff(dir: string, from: string, to: string): Promise<string>
  /** `force` removes it even with changes in it; only for a worktree Sennit just made. */
  removeWorktree(gitRoot: string, worktreePath: string, o?: { force?: boolean }): Promise<void>
  /** `refs/heads/<branch>` exists in the repo at `gitRoot`. */
  branchExists(gitRoot: string, branch: string): Promise<boolean>
  /** `git branch -D`: only for a branch Sennit just made. */
  deleteBranch(gitRoot: string, branch: string): Promise<void>
}

type GitError = Error & { code?: number | string; stderr?: string }

async function runGit(cwd: string, args: string[], o: { timeout?: number } = {}): Promise<string> {
  try {
    const { stdout } = await execFileP('git', args, {
      cwd, timeout: o.timeout ?? GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true,
    })
    return stdout
  } catch (err) {
    const e = err as GitError
    const detail = (e.stderr ?? '').trim() || e.message
    const wrapped: GitError = new Error(`git ${args.join(' ')} failed: ${detail}`)
    wrapped.code = e.code
    wrapped.stderr = e.stderr
    throw wrapped
  }
}

const splitZ = (out: string) => out.split('\0').filter((s) => s !== '')
/** A git path (always `/`) as a filesystem path under `root`. */
const under = (root: string, rel: string) => path.join(root, ...rel.split('/').filter((s) => s !== ''))

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

async function branchExists(gitRoot: string, branch: string): Promise<boolean> {
  try {
    await runGit(gitRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    return true
  } catch (err) {
    if ((err as GitError).code === 1) return false
    throw err
  }
}

/**
 * Where the project folder sits inside its git root ('' at the root). Both are resolved first: git reports its root
 * through no links, while the person's path may go through one (macOS /var vs /private/var, a Windows junction).
 */
async function subfolder(gitRoot: string, projectPath: string): Promise<string> {
  const [root, project] = await Promise.all([fs.realpath(gitRoot), fs.realpath(projectPath)])
  const rel = path.relative(root, project)
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) {
    throw new Error(`The project folder ${projectPath} is not inside its git root ${gitRoot}.`)
  }
  return rel
}

async function readInclude(gitRoot: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path.join(gitRoot, '.worktreeinclude'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}

function runSetup(command: string, cwd: string, o: { timeoutMs?: number } = {}) {
  let output = ''
  const append = (s: string) => {
    output += s
    if (output.length > SETUP_OUTPUT_CHARS) output = output.slice(-SETUP_OUTPUT_CHARS)
  }
  let child: ChildProcess | undefined
  let settled = false
  let stopReason: string | undefined
  let resolveDone!: (r: { ok: boolean; output: string }) => void
  const done = new Promise<{ ok: boolean; output: string }>((resolve) => (resolveDone = resolve))
  let timer: NodeJS.Timeout | undefined

  const finish = (ok: boolean, reason?: string) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (reason !== undefined) append(`${output === '' || output.endsWith('\n') ? '' : '\n'}${reason}\n`)
    resolveDone({ ok, output })
  }
  const stop = (reason: string) => {
    if (settled || stopReason !== undefined) return
    stopReason = reason
    const pid = child?.pid
    const fallback = () => setTimeout(() => finish(false, reason), KILL_GRACE_MS).unref()
    if (pid === undefined) finish(false, reason)
    else void killTree(pid).then(fallback, fallback)
  }

  try {
    child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32' })
  } catch (err) {
    finish(false, `setup could not start: ${(err as Error).message}`)
    return { done, cancel() {} }
  }
  child.stdout?.setEncoding('utf8').on('data', append)
  child.stderr?.setEncoding('utf8').on('data', append)
  child.on('error', (err) => finish(false, `setup could not start: ${err.message}`))
  child.on('close', (code, signal) => {
    if (stopReason !== undefined) finish(false, stopReason)
    else if (code === 0) finish(true)
    else finish(false, `setup failed: exited with ${code !== null ? `code ${code}` : `signal ${signal}`}`)
  })
  const timeoutMs = o.timeoutMs ?? SETUP_TIMEOUT_MS
  timer = setTimeout(() => stop(`setup timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs)
  return { done, cancel: () => stop('setup cancelled') }
}

export const git: GitOps = {
  async head(dir) {
    return (await runGit(dir, ['rev-parse', 'HEAD'])).trim()
  },

  async isClean(dir) {
    return (await runGit(dir, ['status', '--porcelain'])).trim() === ''
  },

  async createWorktree({ projectPath, gitRoot, worktreePath, branch }) {
    const sub = await subfolder(gitRoot, projectPath)
    if (await branchExists(gitRoot, branch)) throw new WorktreeExists(`branch ${branch} already exists`)
    if (await pathExists(worktreePath)) throw new WorktreeExists(`folder ${worktreePath} already exists`)
    const baseCommit = await git.head(projectPath)
    await fs.mkdir(path.dirname(worktreePath), { recursive: true })
    await runGit(projectPath, ['worktree', 'add', '-b', branch, worktreePath, baseCommit], { timeout: WORKTREE_ADD_TIMEOUT_MS })
    return { branch, path: worktreePath, sessionCwd: path.join(worktreePath, sub), baseCommit }
  },

  async copyIncludes(gitRoot, worktreeRoot) {
    const text = await readInclude(gitRoot)
    if (text === undefined) return []
    const rules = parseIncludes(text)
    const listIgnored = (extra: string[]) => runGit(gitRoot, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', ...extra]).then(splitZ)
    const picked: string[] = []
    for (const entry of await listIgnored(['--directory'])) {
      if (!entry.endsWith('/')) {
        if (rules.matches(entry, false)) picked.push(entry)
        continue
      }
      const dir = entry.slice(0, -1)
      if (rules.matches(dir, true)) picked.push(entry)
      else if (rules.reaches(dir)) {
        for (const file of await listIgnored(['--', entry])) if (!file.endsWith('/') && rules.matches(file, false)) picked.push(file)
      }
    }
    for (const rel of picked) {
      const dst = under(worktreeRoot, rel)
      await fs.mkdir(path.dirname(dst), { recursive: true })
      await fs.cp(under(gitRoot, rel), dst, { recursive: true, force: false, errorOnExist: false })
    }
    return picked
  },

  runSetup,

  async diff(dir, from, to) {
    return runGit(dir, ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '-M', from, to])
  },

  async removeWorktree(gitRoot, worktreePath, o = {}) {
    await runGit(gitRoot, ['worktree', 'remove', ...(o.force ? ['--force'] : []), worktreePath])
  },

  branchExists,

  async deleteBranch(gitRoot, branch) {
    await runGit(gitRoot, ['branch', '-D', branch])
  },
}
