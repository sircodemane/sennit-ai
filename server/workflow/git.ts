import { type ChildProcess, execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { CloneInfo } from '../../shared/workflow.ts'
import { killTree } from '../claude/kill-tree.ts'
import { parseIncludes } from './worktree-include.ts'

const execFileP = promisify(execFile)

export const SETUP_TIMEOUT_MS = 15 * 60_000
export const SETUP_OUTPUT_CHARS = 64_000 // keep the tail

const GIT_TIMEOUT_MS = 60_000
const CLONE_TIMEOUT_MS = 10 * 60_000
const GIT_MAX_BUFFER = 64 * 1024 * 1024
/** After a kill, how long to wait for the setup's pipes to close before reporting anyway. */
const KILL_GRACE_MS = 5_000

/** The feature's branch or clone folder is already there; nothing was created. */
export class CloneExists extends Error {}

/** git would not take the push; the message is plain words for the person. */
export class PushRefused extends Error {}

/** Set as the clone's push address, so a plain `git push` there goes nowhere. */
const BLOCKED_PUSH_URL = 'sennit-blocks-pushes-from-this-clone'
const HOOKS_KEY = 'core.hooksPath'
/**
 * Settings the clone takes from the checkout: where the value git uses in the checkout differs from what the clone
 * resolves on its own (a work identity from an includeIf on the checkout's path, say), it goes in the clone's config.
 */
const COPIED_CONFIG_KEYS = ['user.name', 'user.email', 'user.signingkey', 'commit.gpgsign', 'gpg.format', 'core.autocrlf', 'core.eol', 'core.hooksPath']

export type GitOps = {
  head(dir: string): Promise<string>
  /** `git status --porcelain` is empty. */
  isClean(dir: string): Promise<boolean>
  createClone(o: { projectPath: string; gitRoot: string; clonePath: string; branch: string }): Promise<CloneInfo>
  /** Relative paths copied (directories end with '/'); single files are made read-only. */
  copyIncludes(gitRoot: string, cloneRoot: string): Promise<string[]>
  runSetup(command: string, cwd: string, o?: { timeoutMs?: number }): { done: Promise<{ ok: boolean; output: string }>; cancel(): void }
  diff(dir: string, from: string, to: string): Promise<string>
  /** Deletes the clone folder, read-only files included; a missing folder is fine. */
  removeClone(clonePath: string): Promise<void>
  /** Push `commit` to `refs/heads/<branch>` in the checkout at `gitRoot`; never forced. */
  pushBack(o: { clonePath: string; gitRoot: string; commit: string; branch: string }): Promise<void>
  /** `git rev-list --count from..to`. */
  countCommits(dir: string, from: string, to: string): Promise<number>
  /** `refs/heads/<branch>` exists in the repo at `gitRoot`. */
  branchExists(gitRoot: string, branch: string): Promise<boolean>
}

type GitError = Error & { code?: number | string; stderr?: string }

async function runGit(cwd: string, args: string[], o: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  try {
    const { stdout } = await execFileP('git', args, {
      cwd, timeout: o.timeout ?? GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, env: o.env,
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

/** The value git uses in `dir`, from every config file and include that applies there (includeIf among them). */
async function configValue(dir: string, key: string): Promise<string | undefined> {
  try {
    return (await runGit(dir, ['config', '--get', key])).trimEnd()
  } catch (err) {
    if ((err as GitError).code === 1) return undefined
    throw err
  }
}

/**
 * Lets `fs.rm` delete everything under `dir`. A `--local` clone hardlinks its objects to the checkout's, so a file's
 * mode there is the person's file's mode too: on POSIX, where deleting needs only writable directories, no file is
 * touched; Windows won't delete a read-only file, so there (and only there) read-only files are made writable.
 */
export async function makeDeletable(dir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const windows = platform === 'win32'
  if (!windows) await addOwnerWrite(dir) // directories are the clone's own, never linked
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await makeDeletable(full, platform)
    else if (windows && entry.isFile()) await addOwnerWrite(full)
  }
}

/** u+w, keeping the other bits; nothing when already set. */
async function addOwnerWrite(p: string): Promise<void> {
  const { mode } = await fs.lstat(p)
  if ((mode & 0o200) === 0) await fs.chmod(p, (mode & 0o7777) | 0o200)
}

async function removeClone(clonePath: string): Promise<void> {
  await makeDeletable(clonePath).catch((err) => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  })
  await fs.rm(clonePath, { recursive: true, force: true })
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

  async createClone({ projectPath, gitRoot, clonePath, branch }) {
    const sub = await subfolder(gitRoot, projectPath)
    if (await branchExists(gitRoot, branch)) throw new CloneExists(`branch ${branch} already exists`)
    if (await pathExists(clonePath)) throw new CloneExists(`folder ${clonePath} already exists`)
    const baseCommit = await git.head(projectPath)
    await fs.mkdir(path.dirname(clonePath), { recursive: true })
    try {
      // A plain path already clones locally, hardlinking objects where it can and copying where it can't (another
      // drive). An explicit --local makes a failed hardlink fatal instead, so it is left out.
      await runGit(gitRoot, ['clone', '--no-checkout', '--', gitRoot, clonePath], { timeout: CLONE_TIMEOUT_MS })
      // The checkout's settings go in first: core.autocrlf and core.eol decide how files are written out.
      const copyConfig = async (keys: string[]) => {
        for (const key of keys) {
          const value = await configValue(gitRoot, key)
          if (value !== undefined && value !== (await configValue(clonePath, key))) await runGit(clonePath, ['config', '--local', key, value])
        }
      }
      await copyConfig(COPIED_CONFIG_KEYS.filter((k) => k !== HOOKS_KEY))
      await runGit(clonePath, ['remote', 'set-url', '--push', 'origin', BLOCKED_PUSH_URL])
      await runGit(clonePath, ['checkout', '-q', '-b', branch, baseCommit], { timeout: CLONE_TIMEOUT_MS })
      await copyConfig([HOOKS_KEY]) // after the checkout, so its post-checkout hook does not fire
    } catch (err) {
      await removeClone(clonePath).catch(() => {})
      throw err
    }
    return { branch, path: clonePath, sessionCwd: path.join(clonePath, sub), baseCommit }
  },

  async copyIncludes(gitRoot, cloneRoot) {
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
      const dst = under(cloneRoot, rel)
      await fs.mkdir(path.dirname(dst), { recursive: true })
      await fs.cp(under(gitRoot, rel), dst, { recursive: true, force: false, errorOnExist: false })
      if (!rel.endsWith('/') && !(await fs.lstat(dst)).isSymbolicLink()) await fs.chmod(dst, 0o444) // a link would lead to the person's own file
    }
    return picked
  },

  runSetup,

  async diff(dir, from, to) {
    return runGit(dir, ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '-M', from, to])
  },

  removeClone,

  async pushBack({ clonePath, gitRoot, commit, branch }) {
    const env = { ...process.env, LC_ALL: 'C', LANGUAGE: '' } // English messages, so the refusals below are recognised
    const textOf = (err: unknown) => (err as GitError).stderr ?? (err as Error).message
    const missing = (err: unknown) => (err as GitError).code === 'ENOENT' || /does not appear to be a git repository|not a git repository/.test(textOf(err))
    const notFound = () => new PushRefused(`Sennit can't find your project folder at ${gitRoot}. If it moved, update the project in Sennit, then push again.`)
    const checkedOut = () => new PushRefused(`Your project folder has ${branch} checked out, so git won't update it. Check out a different branch there, then push again.`)
    // Refused wherever it is checked out, before git is asked: with receive.denyCurrentBranch set to updateInstead,
    // warn or ignore, git would take the push and rewrite, or fall out of step with, the person's working files.
    let worktrees: string
    try {
      worktrees = await runGit(gitRoot, ['worktree', 'list', '--porcelain'], { env })
    } catch (err) {
      // A missing folder and a missing git program both give ENOENT: the folder tells them apart.
      if ((err as GitError).code === 'ENOENT' && (await fs.stat(gitRoot).then((s) => s.isDirectory(), () => false))) {
        throw new Error("Sennit couldn't run git. Check that git is installed and on your PATH, then push again.")
      }
      throw missing(err) ? notFound() : err
    }
    if (worktrees.split(/\r?\n/).includes(`branch refs/heads/${branch}`)) throw checkedOut()
    try {
      // Only the feature's new objects go to a folder on this machine: the ordinary timeout, so a hung push can't
      // hold up shutdown (which waits for a running push) for the clone's ten minutes.
      await runGit(clonePath, ['push', gitRoot, `${commit}:refs/heads/${branch}`], { env })
    } catch (err) {
      const text = textOf(err)
      if (/refusing to update checked out branch|branch is currently checked out/.test(text)) throw checkedOut()
      if (/does not appear to be a git repository/.test(text)) throw notFound() // ENOENT here would be the clone's folder
      if (/non-fast-forward|fetch first|\[rejected\]/.test(text)) {
        throw new PushRefused(`${branch} in your project folder has commits Sennit's copy doesn't. Sennit never overwrites them; merge or remove them there, then push again.`)
      }
      throw err
    }
  },

  async countCommits(dir, from, to) {
    return Number((await runGit(dir, ['rev-list', '--count', `${from}..${to}`])).trim())
  },

  branchExists,
}
