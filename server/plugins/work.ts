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

type Found = { files: string[]; problems: string[]; tooMany: boolean }

async function walk(root: string, rel: string, out: Found): Promise<void> {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
  for (const entry of entries) {
    if (out.tooMany) return
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) out.problems.push(`links are not allowed: ${entryRel}`)
    else if (entry.isDirectory()) await walk(root, entryRel, out)
    else if (entry.isFile()) {
      out.files.push(entryRel)
      if (out.files.length > PLUGIN_LIMITS.files) out.tooMany = true
    }
  }
}

const MB = 1024 * 1024

export async function readWork(dir: string): Promise<WorkRead> {
  const found: Found = { files: [], problems: [], tooMany: false }
  try {
    await walk(dir, '', found)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: false, problems: ['the work folder is missing'] }
    }
    throw error
  }
  const problems = found.problems
  const paths = found.files.sort()
  if (found.tooMany) {
    // The walk stopped early, so the two required root files may not have been listed.
    for (const name of ['index.html', 'sennit-plugin.json']) {
      if (!paths.includes(name) && (await fs.stat(path.join(dir, name)).catch(() => undefined))?.isFile()) paths.push(name)
    }
    paths.sort()
  }
  if (found.tooMany) problems.push(`more than ${PLUGIN_LIMITS.files} files`)
  if (!paths.includes('index.html')) problems.push('index.html is missing')

  // Sizes first, from stat alone, so a huge folder is refused before anything is read.
  const readable: string[] = []
  let total = 0
  for (const rel of paths) {
    const size = (await fs.stat(path.join(dir, rel))).size
    total += size
    if (size > PLUGIN_LIMITS.fileBytes) problems.push(`${rel} is over ${PLUGIN_LIMITS.fileBytes / MB} MB`)
    else readable.push(rel)
  }
  if (total > PLUGIN_LIMITS.versionBytes) problems.push(`the plugin is over ${PLUGIN_LIMITS.versionBytes / MB} MB`)

  async function load(rel: string): Promise<PluginFile | undefined> {
    const buffer = await fs.readFile(path.join(dir, rel))
    if (buffer.length > PLUGIN_LIMITS.fileBytes) {
      problems.push(`${rel} is over ${PLUGIN_LIMITS.fileBytes / MB} MB`)
      return undefined
    }
    return { path: rel, base64: buffer.toString('base64') }
  }

  let manifest: PluginManifest | undefined
  if (!paths.includes('sennit-plugin.json')) problems.push('sennit-plugin.json is missing')
  else if (readable.includes('sennit-plugin.json')) {
    const raw = await load('sennit-plugin.json')
    if (raw) {
      const parsed = parseManifest(Buffer.from(raw.base64, 'base64').toString('utf8'))
      if (parsed.ok) manifest = parsed.manifest
      else problems.push(...parsed.problems)
    }
  }

  if (problems.length > 0 || !manifest) return { ok: false, problems }
  const files: PluginFile[] = []
  for (const rel of readable) {
    const file = await load(rel)
    if (file) files.push(file)
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, manifest, files }
}

export async function fillWork(dir: string, files: PluginFile[]): Promise<void> {
  const root = path.resolve(dir)
  const targets = files.map((file) => {
    const full = path.resolve(root, ...file.path.split('/'))
    const inside = path.relative(root, full)
    if (!file.path || /^[a-zA-Z]:|\\|^\//.test(file.path) || inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) {
      throw new Error(`${file.path} is outside the work folder`)
    }
    return full
  })
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  for (const [i, file] of files.entries()) {
    const full = targets[i]
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, Buffer.from(file.base64, 'base64'))
  }
}

export async function workDiffers(dir: string, files: PluginFile[]): Promise<boolean> {
  const found: Found = { files: [], problems: [], tooMany: false }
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
