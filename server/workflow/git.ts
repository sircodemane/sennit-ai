import { type ChildProcess, execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { CloneInfo } from '../../shared/workflow.ts'
import { killTree } from '../claude/kill-tree.ts'
import { normalizeRemote } from './deps.ts'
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
/** Set in each clone (`git clone -c` keeps it in the clone's config): `gc.auto=0` would not stop git's detached maintenance. */
const NO_MAINTENANCE = 'maintenance.auto=false'
/**
 * Settings the clone takes from the checkout: where the value git uses in the checkout differs from what the clone
 * resolves on its own (a work identity from an includeIf on the checkout's path, say), it goes in the clone's config.
 */
const COPIED_CONFIG_KEYS = ['user.name', 'user.email', 'user.signingkey', 'commit.gpgsign', 'gpg.format', 'core.autocrlf', 'core.eol', 'core.hooksPath']

export type GitOps = {
  head(dir: string): Promise<string>
  /** The `user.name` and `user.email` git resolves in `dir` (the checkout's own, an includeIf's, or the global one); a missing one is undefined. */
  identity(dir: string): Promise<{ name?: string; email?: string }>
  /** `git status --porcelain` is empty. */
  isClean(dir: string): Promise<boolean>
  createClone(o: { projectPath: string; gitRoot: string; clonePath: string; branch: string }): Promise<CloneInfo>
  /** Relative paths copied (directories end with '/'); single files are made read-only. */
  copyIncludes(gitRoot: string, cloneRoot: string): Promise<string[]>
  /**
   * `started` settles once the command's process exists (its pid), or rejects when it could not start. After `cancel()`
   * or a timeout, `done` settles once the kill has finished and the command's pipes have closed (or the kill grace ran out).
   */
  runSetup(command: string, cwd: string, o?: { timeoutMs?: number; killGraceMs?: number; killTree?: (pid: number) => Promise<void> }): { done: Promise<{ ok: boolean; output: string }>; started: Promise<number>; cancel(): void }
  diff(dir: string, from: string, to: string): Promise<string>
  /** Deletes the clone folder, read-only files included; a missing folder is fine. */
  removeClone(clonePath: string): Promise<void>
  /** Push `commit` to `refs/heads/<branch>` in the checkout at `gitRoot`; never forced. */
  pushBack(o: { clonePath: string; gitRoot: string; commit: string; branch: string }): Promise<void>
  /** `git rev-list --count from..to`. */
  countCommits(dir: string, from: string, to: string): Promise<number>
  /** `refs/heads/<branch>` exists in the repo at `gitRoot`. */
  branchExists(gitRoot: string, branch: string): Promise<boolean>
  /** A read-only checkout of `commit` from `source` at `dir`; reused when already there. Returns `dir`. */
  snapshot(o: { source: string; commit: string; dir: string }): Promise<string>
  removeSnapshot(dir: string): Promise<void>
  /** Merge `commit` (fetched from `source`) into the clone's branch; a conflict is undone and its files named. */
  stackMerge(o: { clonePath: string; source: string; commit: string; message: string }): Promise<{ ok: true } | { ok: false; files: string[] }>
  /** `remote.origin.url`, when there is one. */
  remoteUrl(gitRoot: string): Promise<string | undefined>
  /** The path of the submodule in the clone whose URL is `url`. */
  submodulePathFor(cloneRoot: string, url: string): Promise<string | undefined>
  /**
   * The first needle found in the lines `git diff from to` adds (the net change, so a later commit can take a path out
   * again); case-insensitive on Windows. A diff git can't give (too large, a bad commit) is logged and finds nothing.
   */
  findPaths(dir: string, from: string, to: string, needles: string[], platform?: NodeJS.Platform): Promise<string | undefined>
  /**
   * Keeps untracked `paths` out of `git status` through the clone's own exclude file. Relative paths mean `base`
   * (the clone's root by default); errors quote each path as given.
   */
  excludeLocal(clonePath: string, paths: string[], base?: string): Promise<void>
  changedFiles(dir: string, from: string, to: string): Promise<string[]>
  /** `ancestor` is `descendant` or one of its ancestors. */
  isAncestor(dir: string, ancestor: string, descendant: string): Promise<boolean>
}

type GitError = Error & { code?: number | string; stderr?: string }

/**
 * The environment for every git run. `git status` and other readers take `index.lock` opportunistically to refresh
 * the index, which can make a commit Claude is making at that moment fail; with optional locks off they skip it.
 */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, GIT_OPTIONAL_LOCKS: '0' }
}

async function runGit(cwd: string, args: string[], o: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  try {
    const { stdout } = await execFileP('git', args, {
      cwd, timeout: o.timeout ?? GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, env: gitEnv(o.env),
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
const splitLines = (out: string) => out.split(/\r?\n/).filter((s) => s !== '')
/** The lines a unified diff adds, without their `+`; file headers (`+++ b/...`) are left out. */
function addedLines(diff: string): string[] {
  const out: string[] = []
  let inHunk = false
  for (const line of splitLines(diff)) {
    if (line.startsWith('diff --git ')) inHunk = false
    else if (line.startsWith('@@')) inHunk = true
    else if (inHunk && line.startsWith('+')) out.push(line.slice(1))
  }
  return out
}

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
 * Every value git uses in `dir` for `keys`, from one `git config --list -z`: the last value wins, as for `--get`.
 * Keys are matched the way git reports them (section and name in lower case).
 */
async function configValues(dir: string, keys: string[]): Promise<Map<string, string>> {
  const want = new Map(keys.map((k) => [k.toLowerCase(), k]))
  const found = new Map<string, string>()
  for (const record of splitZ(await runGit(dir, ['config', '--list', '-z']))) {
    const nl = record.indexOf('\n')
    const listed = (nl === -1 ? record : record.slice(0, nl)).toLowerCase()
    const key = want.get(listed)
    if (key !== undefined) found.set(key, nl === -1 ? '' : record.slice(nl + 1).trimEnd()) // a key with no `=` reads as empty
  }
  return found
}

/** Sets in the clone each of `keys` whose value in the checkout is set and differs from what the clone resolves. */
export async function copyConfig(gitRoot: string, clonePath: string, keys: string[]): Promise<void> {
  const [from, have] = await Promise.all([configValues(gitRoot, keys), configValues(clonePath, keys)])
  for (const [key, value] of from) if (value !== have.get(key)) await runGit(clonePath, ['config', '--local', key, value])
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

function runSetup(command: string, cwd: string, o: { timeoutMs?: number; killGraceMs?: number; killTree?: (pid: number) => Promise<void> } = {}) {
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
  let resolveStarted!: (pid: number) => void
  let rejectStarted!: (err: Error) => void
  const started = new Promise<number>((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject })
  started.catch(() => {}) // a caller that never awaits it must not hear of a failed start as an unhandled rejection

  const finish = (ok: boolean, reason?: string) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (reason !== undefined) append(`${output === '' || output.endsWith('\n') ? '' : '\n'}${reason}\n`)
    resolveDone({ ok, output })
  }
  // A stopped run is done once both its kill has finished and the child has closed. The close alone is too early: the
  // shell's pipes close as soon as what it started exits, before that is reaped; the kill returns only once it is gone.
  let closed = false
  let killed = false
  const stop = (reason: string) => {
    if (settled || stopReason !== undefined) return
    stopReason = reason
    const pid = child?.pid
    const afterKill = () => {
      killed = true
      if (closed) finish(false, reason)
      else setTimeout(() => finish(false, reason), o.killGraceMs ?? KILL_GRACE_MS).unref() // a close that never comes
    }
    if (pid === undefined) finish(false, reason)
    else void (o.killTree ?? killTree)(pid).then(afterKill, afterKill)
  }

  try {
    child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32' })
  } catch (err) {
    rejectStarted(err as Error)
    finish(false, `setup could not start: ${(err as Error).message}`)
    return { done, started, cancel() {} }
  }
  child.stdout?.setEncoding('utf8').on('data', append)
  child.stderr?.setEncoding('utf8').on('data', append)
  child.on('spawn', () => resolveStarted(child!.pid!))
  child.on('error', (err) => {
    rejectStarted(err)
    finish(false, `setup could not start: ${err.message}`)
  })
  child.on('close', (code, signal) => {
    closed = true
    if (stopReason !== undefined) {
      if (killed) finish(false, stopReason)
    } else if (code === 0) finish(true)
    else finish(false, `setup failed: exited with ${code !== null ? `code ${code}` : `signal ${signal}`}`)
  })
  const timeoutMs = o.timeoutMs ?? SETUP_TIMEOUT_MS
  timer = setTimeout(() => stop(`setup timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs)
  return { done, started, cancel: () => stop('setup cancelled') }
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
      // drive). An explicit --local makes a failed hardlink fatal instead, so it is left out. git ≥ 2.47 starts
      // maintenance detached after a commit, and its maintenance.lock in the clone races the clone's removal.
      await runGit(gitRoot, ['clone', '--no-checkout', '-c', NO_MAINTENANCE, '--', gitRoot, clonePath], { timeout: CLONE_TIMEOUT_MS })
      // The checkout's settings go in first: core.autocrlf and core.eol decide how files are written out.
      await copyConfig(gitRoot, clonePath, COPIED_CONFIG_KEYS.filter((k) => k !== HOOKS_KEY))
      await runGit(clonePath, ['remote', 'set-url', '--push', 'origin', BLOCKED_PUSH_URL])
      await runGit(clonePath, ['checkout', '-q', '-b', branch, baseCommit], { timeout: CLONE_TIMEOUT_MS })
      await copyConfig(gitRoot, clonePath, [HOOKS_KEY]) // after the checkout, so its post-checkout hook does not fire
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

  async snapshot({ source, commit, dir }) {
    if (await pathExists(dir)) {
      const at = await runGit(dir, ['rev-parse', 'HEAD']).then((s) => s.trim(), () => undefined)
      if (at === commit) return dir
      await removeClone(dir) // a half-made or stale folder
    }
    await fs.mkdir(path.dirname(dir), { recursive: true })
    try {
      await runGit(source, ['clone', '--no-checkout', '-c', NO_MAINTENANCE, '--', source, dir], { timeout: CLONE_TIMEOUT_MS })
      await runGit(dir, ['checkout', '-q', '--detach', commit], { timeout: CLONE_TIMEOUT_MS })
      for (const rel of splitZ(await runGit(dir, ['ls-files', '-z']))) {
        const file = under(dir, rel)
        if (!(await fs.lstat(file)).isSymbolicLink()) await fs.chmod(file, 0o444)
      }
    } catch (err) {
      await removeClone(dir).catch(() => {})
      throw err
    }
    return dir
  },

  removeSnapshot: removeClone,

  async stackMerge({ clonePath, source, commit, message }) {
    await runGit(clonePath, ['fetch', '-q', source, commit], { timeout: CLONE_TIMEOUT_MS })
    if (await git.isAncestor(clonePath, commit, 'HEAD')) return { ok: true }
    try {
      await runGit(clonePath, ['merge', '--no-ff', '--no-edit', '-m', message, commit])
      return { ok: true }
    } catch (err) {
      const files = splitLines(await runGit(clonePath, ['diff', '--name-only', '--diff-filter=U']).catch(() => ''))
      const merging = await runGit(clonePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(() => true, () => false)
      if (merging) {
        await runGit(clonePath, ['merge', '--abort']).catch((abortErr: GitError) => {
          const what = files.length > 0 ? `Merging ${commit} conflicted in ${files.join(', ')}` : (err as Error).message
          throw new Error(`${what}, and Sennit couldn't undo the merge: ${(abortErr.stderr ?? '').trim() || abortErr.message}`)
        })
      }
      if (files.length === 0) throw err // not a conflict
      return { ok: false, files }
    }
  },

  async identity(dir) {
    const [name, email] = await Promise.all([configValue(dir, 'user.name'), configValue(dir, 'user.email')])
    return { ...(name ? { name } : {}), ...(email ? { email } : {}) }
  },

  async remoteUrl(gitRoot) {
    return configValue(gitRoot, 'remote.origin.url')
  },

  async submodulePathFor(cloneRoot, url) {
    let out: string
    try {
      out = await runGit(cloneRoot, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.url$'])
    } catch (err) {
      if ((err as GitError).code === 1) return undefined // no .gitmodules, or no submodule entries
      throw err
    }
    const want = normalizeRemote(url)
    for (const line of splitLines(out)) {
      const m = /^submodule\.(.*)\.url (.*)$/.exec(line)
      if (!m || normalizeRemote(m[2]) !== want) continue
      const named = await runGit(cloneRoot, ['config', '-f', '.gitmodules', '--get', `submodule.${m[1]}.path`]).then((s) => s.trim(), () => '')
      if (named) return named
    }
    return undefined
  },

  async findPaths(dir, from, to, needles, platform = process.platform) {
    let diff: string
    try {
      diff = await runGit(dir, ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', from, to])
    } catch (err) {
      console.error(`Sennit could not search ${from}..${to} in ${dir} for local paths: ${(err as Error).message}`)
      return undefined
    }
    const windows = platform === 'win32'
    const added = addedLines(diff).join('\n')
    const text = windows ? added.toLowerCase() : added
    return needles.find((n) => n !== '' && text.includes(windows ? n.toLowerCase() : n))
  },

  async excludeLocal(clonePath, paths, base = clonePath) {
    const rels: string[] = []
    for (const p of paths) {
      const rel = path.relative(clonePath, path.resolve(base, p))
      if (rel === '' || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) throw new Error(`${p} is outside the clone.`)
      const tracked = await runGit(clonePath, ['ls-files', '--error-unmatch', '--', rel.split(path.sep).join('/')]).then(() => true, (err) => {
        if ((err as GitError).code === 1) return false
        throw err
      })
      if (tracked) throw new Error(`${p} is tracked by git; a link must live in a file git doesn't track.`)
      rels.push(rel.split(path.sep).join('/'))
    }
    const file = path.resolve(clonePath, (await runGit(clonePath, ['rev-parse', '--git-path', 'info/exclude'])).trim())
    const have = new Set(splitLines(await fs.readFile(file, 'utf8').catch(() => '')))
    // Escape gitignore's pattern characters (and a trailing space git would trim) so the line names just this file.
    // The leading `/` already keeps a `#` or `!` from starting the line.
    const add = [...new Set(rels.map((r) => `/${r.replace(/[\\*?[]/g, '\\$&').replace(/ $/, '\\ ')}`))].filter((l) => !have.has(l))
    if (add.length === 0) return
    await fs.mkdir(path.dirname(file), { recursive: true })
    const existing = await fs.readFile(file, 'utf8').catch(() => '')
    await fs.writeFile(file, `${existing}${existing === '' || existing.endsWith('\n') ? '' : '\n'}${add.join('\n')}\n`)
  },

  async isAncestor(dir, ancestor, descendant) {
    return runGit(dir, ['merge-base', '--is-ancestor', ancestor, descendant]).then(() => true, (err) => {
      if ((err as GitError).code === 1) return false
      throw err
    })
  },

  async changedFiles(dir, from, to) {
    return splitLines(await runGit(dir, ['-c', 'core.quotepath=false', 'diff', '--name-only', from, to]))
  },
}
