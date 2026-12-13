import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectInfo } from '../../shared/types.ts';
import { canonicalPath, canonicalPathSync, samePath } from '../paths.ts';
import { transaction } from '../db/db.ts';
import type { Db } from '../db/db.ts';

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;

async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', args, { cwd, timeout: GIT_TIMEOUT_MS });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** The branch checked out in `dir`; undefined when it is not a git folder, git fails or HEAD is detached. */
export async function currentBranch(dir: string): Promise<string | undefined> {
  const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return branch && branch !== 'HEAD' ? branch : undefined;
}

async function gitInfo(dir: string): Promise<{ gitRoot?: string; branch?: string }> {
  const root = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!root) return {};
  const branch = await currentBranch(dir);
  return { gitRoot: path.normalize(root), ...(branch ? { branch } : {}) };
}

/** Replace every project row, in order. */
export function writeProjectRows(db: Db, projects: ProjectInfo[]): void {
  transaction(db, () => {
    db.exec('DELETE FROM projects');
    const insert = db.prepare('INSERT INTO projects (id, position, doc) VALUES (?, ?, ?)');
    projects.forEach((p, i) => insert.run(p.id, i, JSON.stringify(p)));
  });
}

export class ProjectStore {
  private readonly db: Db;
  private projects: ProjectInfo[];

  private constructor(db: Db, projects: ProjectInfo[]) {
    this.db = db;
    this.projects = projects;
  }

  static load(db: Db): ProjectStore {
    const rows = db.prepare('SELECT doc FROM projects ORDER BY position').all() as { doc: string }[];
    const projects = rows.map((r) => JSON.parse(r.doc) as ProjectInfo);
    // Resolve each stored path once. Projects are never merged, even when two now share a folder; one that cannot be
    // resolved (a missing folder, no access) keeps the path it has.
    let changed = false;
    for (const p of projects) {
      let real: string;
      try {
        real = canonicalPathSync(p.path);
      } catch {
        continue;
      }
      if (real !== p.path) {
        p.path = real;
        changed = true;
      }
    }
    if (changed) writeProjectRows(db, projects);
    return new ProjectStore(db, projects);
  }

  list(): ProjectInfo[] {
    return [...this.projects];
  }

  get(id: string): ProjectInfo | undefined {
    return this.projects.find((p) => p.id === id);
  }

  async add(input: string): Promise<ProjectInfo> {
    const dir = await canonicalPath(input);
    const isDir = await fs.stat(dir).then((s) => s.isDirectory(), () => false);
    if (!isDir) throw new Error(`Not a folder: ${input}`);
    const existing = this.projects.find((p) => samePath(p.path, dir));
    if (existing) return existing;
    const project: ProjectInfo = {
      id: randomUUID(),
      name: path.basename(dir) || dir,
      path: dir,
      ...(await gitInfo(dir)),
    };
    this.projects.push(project);
    await this.save();
    return project;
  }

  /** Changes only the name Sennit shows; the folder is untouched. */
  async rename(id: string, name: string): Promise<ProjectInfo> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('A name cannot be empty');
    const project = this.get(id);
    if (!project) throw new Error(`Unknown project: ${id}`);
    project.name = trimmed;
    await this.save();
    return { ...project };
  }

  async remove(id: string): Promise<void> {
    this.projects = this.projects.filter((p) => p.id !== id);
    await this.save();
  }

  async worktrees(id: string): Promise<{ path: string; branch?: string }[]> {
    const project = this.get(id);
    if (!project) throw new Error(`Unknown project: ${id}`);
    const out = project.gitRoot ? await git(project.path, ['worktree', 'list', '--porcelain']) : null;
    if (!out) return [{ path: project.path }];
    const result: { path: string; branch?: string }[] = [];
    for (const block of out.split(/\r?\n\r?\n/)) {
      let wt: { path: string; branch?: string } | undefined;
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) wt = { path: path.normalize(line.slice(9)) };
        else if (wt && line.startsWith('branch ')) wt.branch = line.slice(7).replace(/^refs\/heads\//, '');
      }
      if (wt) result.push(wt);
    }
    for (const wt of result) wt.path = await canonicalPath(wt.path);
    return result.length ? result : [{ path: project.path }];
  }

  private async save(): Promise<void> {
    writeProjectRows(this.db, this.projects);
  }
}
