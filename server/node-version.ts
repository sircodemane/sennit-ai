/** The oldest Node.js Sennit runs on, as package.json `engines` says. Keep the two the same. */
export const MIN_NODE = '24.15.0'

/** Why this Node.js is too old for Sennit, or null if it will do. `version` is `process.versions.node`. */
export function nodeTooOld(version: string): string | null {
  const have = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const need = MIN_NODE.split('.').map(Number)
  for (let i = 0; i < need.length; i++) {
    const h = have[i] ?? 0
    if (h !== need[i]) return h > need[i]! ? null : `Sennit needs Node.js ${MIN_NODE} or later; this is Node.js ${version}.`
  }
  return null
}
