import { execFile } from 'node:child_process'

const GRACE_MS = 2000
const POLL_MS = 50

/**
 * A group signal that reached no one we may signal: ESRCH (no member left) or EPERM. macOS answers EPERM, where Linux
 * answers ok, when every member left is an unreaped zombie (#39), and errno can't tell that from a member running as
 * another user, which we could not kill anyway. Either way there is nothing left for us to stop.
 */
const isGone = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return code === 'ESRCH' || code === 'EPERM'
}

/**
 * Kill a process and everything it started.
 * Windows: `taskkill /PID <pid> /T /F` (a non-zero exit for a process that is already gone is fine).
 * Elsewhere the process must lead its own group (spawned `detached`): SIGTERM the group, wait up to `graceMs` (default 2 s, polling every `pollMs`, default 50 ms), then SIGKILL.
 * It returns early once no member is left that we may signal (see isGone).
 */
export async function killTree(pid: number, o: { graceMs?: number; pollMs?: number } = {}): Promise<void> {
  // 0 and negative pids name our own group or every process we may signal, never one tree.
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true }, () => resolve())
    })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch (e) {
    if (isGone(e)) return
    throw e
  }
  const deadline = Date.now() + (o.graceMs ?? GRACE_MS)
  while (Date.now() < deadline) {
    try {
      process.kill(-pid, 0)
    } catch (e) {
      if (isGone(e)) return
      throw e
    }
    await new Promise((r) => setTimeout(r, o.pollMs ?? POLL_MS))
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (e) {
    if (!isGone(e)) throw e
  }
}
