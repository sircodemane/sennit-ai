import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Health, Settings } from '../shared/types.ts'
import { resolveClaude } from './claude/binary.ts'
import { MIN_CLI_VERSION, TESTED_CLI_VERSION, compareVersions } from './claude/version.ts'

const NOT_FOUND = 'Claude Code was not found. Install it or set its path in Settings.'

async function claudeHealth(settings: Settings, resolve: typeof resolveClaude): Promise<Health['claude']> {
  try {
    const r = await resolve(settings.claudePath)
    if ('error' in r) {
      return { status: 'missing', message: r.error.startsWith('Claude Code was not found') ? NOT_FOUND : r.error }
    }
    const script = r.prefixArgs?.[0]
    const base = { path: r.command, ...(script ? { script } : {}), version: r.version }
    if (compareVersions(r.version, MIN_CLI_VERSION) < 0) {
      return { status: 'too_old', ...base, message: `Claude Code ${r.version} is too old. Sennit needs ${MIN_CLI_VERSION} or newer.` }
    }
    if (compareVersions(r.version, TESTED_CLI_VERSION) > 0) {
      return { status: 'newer', ...base, message: `Newer than the version Sennit was tested with (${TESTED_CLI_VERSION}).` }
    }
    return { status: 'ok', ...base, message: `Claude Code ${r.version}` }
  } catch (e) {
    return { status: 'missing', message: e instanceof Error ? e.message : String(e) }
  }
}

async function isWritable(home: string): Promise<boolean> {
  const probe = path.join(home, `.write-test-${randomUUID()}`)
  try {
    await fs.mkdir(home, { recursive: true })
    await fs.writeFile(probe, 'ok')
    await fs.rm(probe, { force: true })
    return true
  } catch {
    await fs.rm(probe, { force: true }).catch(() => {})
    return false
  }
}

/** What the health strip shows: the Claude Code install, the signed-in account, and whether the store can be written. Never throws. */
export async function computeHealth(deps: { home: string; settings: Settings; resolve?: typeof resolveClaude }): Promise<Health> {
  const [claude, writable] = await Promise.all([
    claudeHealth(deps.settings, deps.resolve ?? resolveClaude),
    isWritable(deps.home),
  ])
  return { claude, account: deps.settings.cache.account, store: { path: deps.home, writable } }
}
