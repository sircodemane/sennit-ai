const pad = (n: number) => String(n).padStart(2, '0')

/** "14s", "2m 08s", "1h 02m": how long a finished turn took. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${pad(m)}m`
  if (m > 0) return `${m}m ${pad(s)}s`
  return `${s}s`
}

/** "0:42", "1:12", "1:02:03": the running clock on the activity line. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function relativeTime(iso: string, now: number): string {
  const minutes = Math.floor(Math.max(0, now - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return `${Math.floor(hours / 24)} d ago`
}

/** The time of day when the moment is today (local time), else the date: "11:20" or "Dec 5". */
export function clockTime(iso: string, now: number): string {
  const d = new Date(iso)
  if (d.toDateString() === new Date(now).toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const looksWindows = (p: string) => /^[a-zA-Z]:/.test(p) || p.includes('\\')

/** The path as shown: home folder as `~`, and cut at the start (at a separator) when longer than `max`. */
export function displayPath(path: string, home: string | null, max = 34): string {
  let out = path
  if (home) {
    const windows = looksWindows(path)
    const h = home.replace(/[\\/]+$/, '')
    // Windows: compare ignoring case and slash style; the path keeps its own separators.
    const norm = (x: string) => (windows ? x.replace(/\//g, '\\').toLowerCase() : x)
    const same = norm(path.slice(0, h.length)) === norm(h)
    const next = path[h.length]
    if (same && (next === undefined || next === '\\' || next === '/')) out = '~' + path.slice(h.length)
  }
  if (out.length <= max) return out
  const keep = out.slice(out.length - (max - 1))
  const at = keep.search(/[\\/]/)
  // No separator in the tail: cut mid-name rather than show nothing useful.
  return '…' + (at === -1 ? keep : keep.slice(at))
}
