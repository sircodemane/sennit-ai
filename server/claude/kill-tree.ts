import { execFile } from 'node:child_process'

const GRACE_MS = 2000

const isEsrch = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === 'ESRCH'

/**
 * Kill a process and everything it started.
 * Windows: `taskkill /PID <pid> /T /F` (a non-zero exit for a process that is already gone is fine).
 * Elsewhere the process must lead its own group (spawned `detached`): SIGTERM the group, wait up to 2 s, then SIGKILL.
 */
export async function killTree(pid: number): Promise<void> {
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
    if (isEsrch(e)) return
    throw e
  }
  const deadline = Date.now() + GRACE_MS
  while (Date.now() < deadline) {
    try {
      process.kill(-pid, 0)
    } catch (e) {
      if (isEsrch(e)) return
      throw e
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (e) {
    if (!isEsrch(e)) throw e
  }
}
