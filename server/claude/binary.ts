import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { sanitizeText } from './sanitize.ts'
import { parseVersionOutput } from './version.ts'

export type ResolvedClaude = { command: string; prefixArgs?: string[]; version: string } | { error: string }
type Exec = (cmd: string, args: string[]) => Promise<string>

const defaultExec: Exec = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { shell: false, windowsHide: true, timeout: 15_000, encoding: 'utf8' }, (err, stdout) => {
    if (err) reject(err)
    else resolve(stdout)
  })
})

const needsExe = (found: string) => ({ error: `Found ${found}, but Sennit needs claude.exe. Set its path in Settings.` })

/**
 * Find the `claude` binary (the configured path, else `where.exe` / `which`) and read its version.
 * Never runs anything through a shell: a Windows `.cmd`/`.bat` shim is read and its target run directly.
 */
export async function resolveClaude(
  configured: string | null,
  deps: { exec?: Exec; platform?: NodeJS.Platform } = {},
): Promise<ResolvedClaude> {
  const exec = deps.exec ?? defaultExec
  const platform = deps.platform ?? process.platform

  let found: string
  if (configured) {
    found = configured
  } else {
    let out: string
    try {
      out = await exec(platform === 'win32' ? 'where.exe' : 'which', ['claude'])
    } catch {
      return { error: 'Claude Code was not found on PATH. Install it, or set its path in Settings.' }
    }
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) return { error: 'Claude Code was not found on PATH. Install it, or set its path in Settings.' }
    found = platform === 'win32'
      ? lines.find((l) => /\.exe$/i.test(l)) ?? lines.find((l) => /\.(cmd|bat)$/i.test(l)) ?? lines[0]
      : lines[0]
    if (platform === 'win32' && !/\.(exe|cmd|bat)$/i.test(found)) return needsExe(found)
  }

  let launch: { command: string; prefixArgs?: string[] }
  if (/\.(cmd|bat)$/i.test(found)) {
    const target = await shimTarget(found)
    if (!target) return needsExe(found)
    launch = target
  } else {
    launch = { command: found }
  }

  let out: string
  try {
    out = await exec(launch.command, [...(launch.prefixArgs ?? []), '--version'])
  } catch (e) {
    return { error: `Could not run ${found} --version: ${sanitizeText(e instanceof Error ? e.message : String(e))}` }
  }
  const version = parseVersionOutput(out)
  if (!version) return { error: `Could not read the version of ${found} from: ${sanitizeText(out).trim().slice(0, 200)}` }
  return { ...launch, version }
}

/** The program an npm-style `.cmd` shim runs: `"%dp0%\…\x.exe" %*` or `"%_prog%" "%dp0%\…\cli.js" %*`. */
async function shimTarget(shim: string): Promise<{ command: string; prefixArgs?: string[] } | null> {
  let text: string
  try {
    text = await fs.readFile(shim, 'utf8')
  } catch {
    return null
  }
  const dir = path.dirname(shim)
  const targets = text
    .split(/\r?\n/)
    .filter((line) => line.includes('%*'))
    .flatMap((line) => [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]))
    .map((q) => /^%~?dp0%?(.*)$/i.exec(q)?.[1])
    .filter((rel): rel is string => rel !== undefined && rel.trim() !== '')
  const rel = targets[targets.length - 1]
  if (!rel) return null
  const target = path.resolve(dir, rel.replace(/[\\/]+/g, path.sep).replace(/^[\\/]+/, ''))
  if (/\.exe$/i.test(target)) return { command: target }
  if (/\.[cm]?js$/i.test(target)) return { command: process.execPath, prefixArgs: [target] }
  return null
}
