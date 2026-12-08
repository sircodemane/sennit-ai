import fs from 'node:fs/promises'
import path from 'node:path'
import type { Feature, ReviewRecord, Task } from '../../shared/workflow.ts'
import { featureDir, PRIVATE_DIR, PRIVATE_FILE } from '../paths.ts'
import { readJson, writeJsonAtomic } from '../store/json-file.ts'

export function slugify(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  return slug || 'feature'
}

async function writeText(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIR })
  await fs.writeFile(file, text, { encoding: 'utf8', mode: PRIVATE_FILE })
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

export class FeatureStore {
  private readonly home: string
  constructor(home: string) {
    this.home = home
  }

  private dir(f: Feature): string {
    return featureDir(this.home, f.projectId, f.id)
  }

  async loadAll(): Promise<{ feature: Feature; tasks: Task[] }[]> {
    const out: { feature: Feature; tasks: Task[] }[] = []
    const projectsRoot = path.join(this.home, 'projects')
    for (const pid of await listDirs(projectsRoot)) {
      const featuresRoot = path.join(projectsRoot, pid, 'features')
      for (const fid of await listDirs(featuresRoot)) {
        const dir = path.join(featuresRoot, fid)
        try {
          const feature = await readJson<Feature | undefined>(path.join(dir, 'feature.json'), undefined)
          if (!feature) continue
          const tasks = await readJson<Task[]>(path.join(dir, 'tasks.json'), [])
          out.push({ feature, tasks })
        } catch (err) {
          console.warn(`Skipping unreadable feature folder ${dir}: ${(err as Error).message}`)
        }
      }
    }
    return out
  }

  async create(feature: Feature, startText: string): Promise<void> {
    const dir = this.dir(feature)
    await writeJsonAtomic(path.join(dir, 'feature.json'), feature)
    await writeJsonAtomic(path.join(dir, 'tasks.json'), [])
    await writeText(path.join(dir, 'start.md'), startText)
  }

  async save(feature: Feature, tasks: Task[]): Promise<void> {
    const dir = this.dir(feature)
    await writeJsonAtomic(path.join(dir, 'feature.json'), feature)
    await writeJsonAtomic(path.join(dir, 'tasks.json'), tasks)
  }

  async saveSpec(feature: Feature, markdown: string): Promise<number> {
    const dir = this.dir(feature)
    const current = path.join(dir, 'spec.md')
    try {
      await fs.rename(current, path.join(dir, `spec.${feature.specVersion}.md`))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    await writeText(current, markdown)
    return feature.specVersion + 1
  }

  async readSpec(feature: Feature, version?: number): Promise<string | undefined> {
    const name = version === undefined || version === feature.specVersion ? 'spec.md' : `spec.${version}.md`
    return readText(path.join(this.dir(feature), name))
  }

  async readStart(feature: Feature): Promise<string> {
    return (await readText(path.join(this.dir(feature), 'start.md'))) ?? ''
  }

  async writeReview(feature: Feature, taskId: string, review: ReviewRecord): Promise<string> {
    const name = `${taskId}-${review.pass}-${review.round}.json`
    await writeJsonAtomic(path.join(this.dir(feature), 'reviews', name), review)
    return name
  }

  async readReviews(feature: Feature, taskId: string): Promise<ReviewRecord[]> {
    const dir = path.join(this.dir(feature), 'reviews')
    let names: string[]
    try {
      names = await fs.readdir(dir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    const prefix = `${taskId}-`
    const mine = names.filter((n) => n.startsWith(prefix) && /^\d+-\d+\.json$/.test(n.slice(prefix.length)))
    const records = await Promise.all(mine.map((n) => readJson<ReviewRecord | undefined>(path.join(dir, n), undefined)))
    return records.filter((r): r is ReviewRecord => !!r).sort((a, b) => a.pass - b.pass || a.round - b.round)
  }

  async remove(feature: Feature): Promise<void> {
    await fs.rm(this.dir(feature), { recursive: true, force: true })
  }
}
