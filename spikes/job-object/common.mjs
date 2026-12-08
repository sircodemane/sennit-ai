import { execFileSync, spawn } from 'node:child_process'

export const BASH = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Is the PID alive, per tasklist? Returns the image name or null. */
export function alive(pid) {
  const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true })
  const m = out.match(/^"([^"]+)","(\d+)"/m)
  return m && Number(m[2]) === pid ? m[1] : null
}

export function kill(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true }) } catch {}
}

/** Read lines from a child's stdout until one matches; resolves with the match. */
export function waitLine(stream, re, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let buf = ''
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${re}; got: ${buf}`)), timeoutMs)
    const on = (chunk) => {
      buf += chunk
      const m = buf.match(re)
      if (m) { clearTimeout(t); stream.off('data', on); resolve(m) }
    }
    stream.setEncoding('utf8')
    stream.on('data', on)
  })
}

export { spawn }

/** PIDs of live processes whose command line contains `marker` (WMI via PowerShell). */
export function findByCmd(marker) {
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -and $_.Name -ne 'powershell.exe' } | ForEach-Object { $_.ProcessId }`
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
  return out.split(/\s+/).filter(Boolean).map(Number)
}
