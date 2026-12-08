/**
 * Copies the workflow role briefs into the build: `tsc` emits only `.js`, but the server reads
 * `server/workflow/prompts/*.md` next to its compiled module. Run by `npm run build`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FROM = path.join(ROOT, 'server', 'workflow', 'prompts')
const TO = path.join(ROOT, 'dist', 'server', 'workflow', 'prompts')

/** Copies every `*.md` in `fromDir` into `toDir` (created if missing). Returns the names copied. */
export async function copyPrompts(fromDir: string, toDir: string): Promise<string[]> {
  const names = (await fs.promises.readdir(fromDir)).filter((f) => f.toLowerCase().endsWith('.md'))
  await fs.promises.mkdir(toDir, { recursive: true })
  for (const name of names) await fs.promises.copyFile(path.join(fromDir, name), path.join(toDir, name))
  return names
}

function isMain(): boolean {
  const script = process.argv[1]
  if (!script) return false
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  try {
    return norm(fs.realpathSync(script)) === norm(fs.realpathSync(fileURLToPath(import.meta.url)))
  } catch {
    return false
  }
}

if (isMain()) {
  const names = await copyPrompts(FROM, TO)
  if (names.length === 0) {
    console.error(`No briefs found in ${FROM}`)
    process.exitCode = 1
  } else {
    console.log(`Copied ${names.length} briefs to ${path.relative(ROOT, TO)}`)
  }
}
