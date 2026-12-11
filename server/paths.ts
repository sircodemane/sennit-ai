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
