import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Modes for Sennit's own folders and log files: only the user can read them (POSIX; Windows ignores them). */
export const PRIVATE_DIR = 0o700;
export const PRIVATE_FILE = 0o600;

export function sennitHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.SENNIT_HOME ? path.resolve(env.SENNIT_HOME) : path.join(os.homedir(), '.sennit');
}

export function sessionDir(home: string, id: string): string {
  return path.join(home, 'sessions', id);
}

export function samePath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const flavor = platform === 'win32' ? path.win32 : path.posix;
  const norm = (p: string) => {
    let n = flavor.normalize(p);
    while (n.length > 1 && (n.endsWith('/') || n.endsWith('\\')) && flavor.parse(n).root !== n) {
      n = n.slice(0, -1);
    }
    return platform === 'win32' ? n.toLowerCase() : n;
  };
  return norm(a) === norm(b);
}

/**
 * The real path of a folder: links followed, 8.3 short names and /var-style aliases expanded, as git, Claude and the OS
 * report it. A path that does not exist is returned resolved but otherwise as given.
 */
export async function canonicalPath(p: string): Promise<string> {
  const resolved = path.resolve(p);
  try {
    return await fs.realpath(resolved);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return resolved;
    throw e;
  }
}

/** `canonicalPath` for the one place that cannot wait (loading the project list); same result, same ENOENT fallback. */
export function canonicalPathSync(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fsSync.realpathSync.native(resolved);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return resolved;
    throw e;
  }
}

export function featureDir(home: string, projectId: string, featureId: string): string {
  return path.join(home, 'projects', projectId, 'features', featureId);
}

export function cloneDir(home: string, projectId: string, slug: string): string {
  return path.join(home, 'clones', projectId, slug);
}

/** Where a read-only snapshot of an upstream feature's commit is kept. */
export function snapshotDir(home: string, featureId: string, commit: string): string {
  return path.join(home, 'snapshots', featureId, commit.slice(0, 12));
}

/** The empty folder Claude starts in when Sennit only reads its models and account: no project's settings load there. */
export function claudeInfoDir(home: string): string {
  return path.join(home, 'claude-info');
}
