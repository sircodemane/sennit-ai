import fs from 'node:fs/promises'
import path from 'node:path'
import { PLUGIN_LIMITS, parseManifest } from '../../shared/plugins.ts'
import type { PluginFile, PluginManifest } from '../../shared/plugins.ts'

export function pluginsDir(home: string): string {
  return path.join(home, 'plugins')
}

export function workDir(home: string, id: string): string {
  return path.join(pluginsDir(home), id, 'work')
}

export type WorkRead =
  | { ok: true; manifest: PluginManifest; files: PluginFile[] }
  | { ok: false; problems: string[] }

async function walk(root: string, rel: string, out: { files: string[]; problems: string[] }): Promise<void> {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
  for (const entry of entries) {
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) out.problems.push(`links are not allowed: ${entryRel}`)
    else if (entry.isDirectory()) await walk(root, entryRel, out)
    else if (entry.isFile()) out.files.push(entryRel)
  }
}

export async function readWork(dir: string): Promise<WorkRead> {
  const found = { files: [] as string[], problems: [] as string[] }
  await walk(dir, '', found)
  const problems = found.problems
  const paths = found.files.sort()
  if (paths.length > PLUGIN_LIMITS.files) problems.push(`more than ${PLUGIN_LIMITS.files} files`)
  if (!paths.includes('index.html')) problems.push('index.html is missing')

  const files: PluginFile[] = []
  let total = 0
  for (const rel of paths) {
    const full = path.join(dir, rel)
    const size = (await fs.stat(full)).size
    total += size
    if (size > PLUGIN_LIMITS.fileBytes) {
      problems.push(`${rel} is over ${PLUGIN_LIMITS.fileBytes / (1024 * 1024)} MB`)
      continue
    }
    files.push({ path: rel, base64: (await fs.readFile(full)).toString('base64') })
  }
  if (total > PLUGIN_LIMITS.versionBytes) {
    problems.push(`the plugin is over ${PLUGIN_LIMITS.versionBytes / (1024 * 1024)} MB`)
  }

  let manifest: PluginManifest | undefined
  const raw = files.find((f) => f.path === 'sennit-plugin.json')
  if (!raw) {
    if (!paths.includes('sennit-plugin.json')) problems.push('sennit-plugin.json is missing')
  } else {
    const parsed = parseManifest(Buffer.from(raw.base64, 'base64').toString('utf8'))
    if (parsed.ok) manifest = parsed.manifest
    else problems.push(...parsed.problems)
  }

  if (problems.length > 0 || !manifest) return { ok: false, problems }
  return { ok: true, manifest, files }
}

export async function fillWork(dir: string, files: PluginFile[]): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  for (const file of files) {
    const full = path.join(dir, ...file.path.split('/'))
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, Buffer.from(file.base64, 'base64'))
  }
}

export async function workDiffers(dir: string, files: PluginFile[]): Promise<boolean> {
  const found = { files: [] as string[], problems: [] as string[] }
  try {
    await walk(dir, '', found)
  } catch {
    return true
  }
  const paths = found.files.sort()
  const wanted = files.map((f) => f.path).sort()
  if (found.problems.length > 0 || paths.length !== wanted.length) return true
  if (paths.some((p, i) => p !== wanted[i])) return true
  for (const file of files) {
    const onDisk = await fs.readFile(path.join(dir, ...file.path.split('/')))
    if (!onDisk.equals(Buffer.from(file.base64, 'base64'))) return true
  }
  return false
}
