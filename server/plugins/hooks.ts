import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { HOOK_CONFIG_FILES, HOOK_FOLDERS, normalizePluginPath } from '../../shared/plugins.ts';
import { canonicalPath } from '../paths.ts';

const execFileP = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileP('git', args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' });
  return stdout;
}

/**
 * The folder git runs this project's hooks from (`core.hooksPath`, else .git/hooks), project-relative and normalized,
 * when it lies inside the project and outside .git; else null. A folder that isn't a repo, or git missing or failing,
 * gives null: it never stops an ordinary write.
 */
export async function hooksFolder(
  projectRoot: string,
  run: (args: string[], cwd: string) => Promise<string> = runGit,
): Promise<string | null> {
  const fold = process.platform === 'win32';
  try {
    const root = await canonicalPath(projectRoot);
    const answer = (await run(['rev-parse', '--git-path', 'hooks'], root)).trim();
    if (answer === '') return null;
    const folder = await canonicalPath(path.resolve(root, answer));
    const rel = path.relative(fold ? root.toLowerCase() : root, fold ? folder.toLowerCase() : folder);
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const normalized = normalizePluginPath(rel, fold);
    if (normalized.split('/').some((s) => s.toLowerCase() === '.git')) return null;
    return normalized;
  } catch {
    return null;
  }
}

/** Whether a project-relative path runs when the person commits: in a hook folder, in `hooksRel`, or a hook config file. */
export function isHookPath(rel: string, hooksRel: string | null, fold: boolean): boolean {
  const p = normalizePluginPath(rel, fold);
  const under = (folder: string) => p.startsWith(`${normalizePluginPath(folder, fold)}/`);
  if (HOOK_FOLDERS.some(under)) return true;
  if (hooksRel !== null && under(hooksRel)) return true;
  const last = p.split('/').pop() ?? '';
  return HOOK_CONFIG_FILES.some((name) => normalizePluginPath(name, fold) === last);
}
