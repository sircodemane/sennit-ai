import fs from 'node:fs/promises'
import path from 'node:path'
import { PRIVATE_DIR } from './paths.ts'

export type InstanceInfo = { pid: number; port: number; token: string }
export type ClaimResult = { claimed: true } | { claimed: false; existing: InstanceInfo }

/** How long a server.json that cannot be parsed gets to finish being written before it counts as stale. */
const WRITE_GRACE_MS = 100

const instanceFile = (home: string) => path.join(home, 'server.json')

function isInstanceInfo(x: unknown): x is InstanceInfo {
  if (typeof x !== 'object' || x === null) return false
  const o = x as Record<string, unknown>
  return Number.isInteger(o.pid) && (o.pid as number) > 0 && Number.isInteger(o.port) && typeof o.token === 'string'
}

/** `kill(pid, 0)` checks without signalling. EPERM means it exists but belongs to someone else: alive. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Create server.json only if it does not exist (`wx`), readable only by the user on POSIX. False when it exists. */
async function createExclusive(file: string, info: InstanceInfo): Promise<boolean> {
  let handle: fs.FileHandle
  try {
    handle = await fs.open(file, 'wx', 0o600)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: info.pid, port: info.port, token: info.token }) + '\n', 'utf8')
  } catch (err) {
    await handle.close().catch(() => {})
    await fs.rm(file, { force: true })
    throw err
  }
  await handle.close()
  return true
}

type Existing = { text: string; info: InstanceInfo | null }

/** The current server.json, its text and what it names (null when unparseable). Null when it is gone. */
async function readExisting(file: string): Promise<Existing | null> {
  for (let attempt = 0; ; attempt++) {
    let text: string
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
    let info: InstanceInfo | null = null
    try {
      const parsed: unknown = JSON.parse(text)
      if (isInstanceInfo(parsed)) info = { pid: parsed.pid, port: parsed.port, token: parsed.token }
    } catch {
      // not JSON
    }
    // Another instance may have just created it and not written it yet: look once more before calling it stale.
    if (info || attempt > 0) return { text, info }
    await new Promise((r) => setTimeout(r, WRITE_GRACE_MS))
  }
}

/**
 * Claim `<home>/server.json` for this process. A file naming a live pid wins (and, when given, `isAlive` must agree:
 * pids get reused); a dead pid, or a file that cannot be read, is stale and replaced. Never touches the network.
 */
export async function claimInstance(
  home: string,
  info: InstanceInfo,
  deps: { isAlive?: (existing: InstanceInfo) => Promise<boolean> } = {},
): Promise<ClaimResult> {
  const file = instanceFile(home)
  await fs.mkdir(home, { recursive: true, mode: PRIVATE_DIR })
  for (let attempt = 0; ; attempt++) {
    if (await createExclusive(file, info)) return { claimed: true }
    const existing = await readExisting(file)
    const live = existing?.info
    if (live && pidAlive(live.pid) && (!deps.isAlive || (await deps.isAlive(live)))) return { claimed: false, existing: live }
    if (attempt > 0) throw new Error(`Could not claim ${file}: another Sennit is starting at the same time.`)
    // Remove the stale file only if it is still the one judged stale, not a claim another instance just made.
    if (existing && (await fs.readFile(file, 'utf8').catch(() => null)) === existing.text) await fs.rm(file, { force: true })
  }
}

/** Remove server.json, but only while it still names this process. */
export async function releaseInstance(home: string, pid: number = process.pid): Promise<void> {
  const file = instanceFile(home)
  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return // gone, unreadable or not JSON: not ours to remove
  }
  if (isInstanceInfo(parsed) && parsed.pid === pid) await fs.rm(file, { force: true })
}
