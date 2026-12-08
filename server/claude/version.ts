/** Oldest Claude Code that Sennit runs (needs `hook_on_failure_supported` and the control requests it uses). */
export const MIN_CLI_VERSION = '2.1.337'
/** Newest Claude Code Sennit was tested against; newer ones run, with a quiet note in Settings (no strip). */
export const TESTED_CLI_VERSION = '2.1.339'

/** Numeric, segment-by-segment comparison of dotted versions; missing segments count as 0. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map((s) => parseInt(s, 10) || 0)
  const pb = b.split('.').map((s) => parseInt(s, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** `"2.1.337 (Claude Code)"` → `"2.1.337"`; null when the output carries no version. */
export function parseVersionOutput(stdout: string): string | null {
  return /\b(\d+\.\d+\.\d+)\b/.exec(stdout)?.[1] ?? null
}
