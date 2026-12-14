import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalPathSync } from '../paths.ts';
import { hooksFolder, isHookPath } from './hooks.ts';

describe('hooksFolder', () => {
  let root: string;
  let project: string;

  beforeEach(() => {
    root = canonicalPathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-hooks-')));
    project = path.join(root, 'project');
    fs.mkdirSync(project);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const answering = (out: string) => async () => out;

  it('gives a relative answer as it is', async () => {
    expect(await hooksFolder(project, answering('.githooks\n'))).toBe('.githooks');
    expect(await hooksFolder(project, answering('hooks\n'))).toBe('hooks');
  });

  it('gives an absolute answer inside the project in its relative form', async () => {
    expect(await hooksFolder(project, answering(`${path.join(project, 'tools', 'Hooks')}\n`))).toBe(
      process.platform === 'win32' ? 'tools/hooks' : 'tools/Hooks',
    );
  });

  it('gives null for the folder inside .git', async () => {
    expect(await hooksFolder(project, answering('.git/hooks\n'))).toBeNull();
    expect(await hooksFolder(project, answering(`${path.join(project, '.git', 'hooks')}\n`))).toBeNull();
  });

  it('gives null for a folder outside the project', async () => {
    expect(await hooksFolder(project, answering(`${path.join(root, 'elsewhere')}\n`))).toBeNull();
    expect(await hooksFolder(project, answering('../hooks\n'))).toBeNull();
  });

  it('gives null when git fails (not a repo, git missing)', async () => {
    expect(await hooksFolder(project, async () => Promise.reject(new Error('not a git repository')))).toBeNull();
  });

  it('runs git in the project with the hooks question', async () => {
    const calls: { args: string[]; cwd: string }[] = [];
    await hooksFolder(project, async (args, cwd) => {
      calls.push({ args, cwd });
      return 'hooks\n';
    });
    expect(calls).toEqual([{ args: ['rev-parse', '--git-path', 'hooks'], cwd: project }]);
  });

  const gitIn = (cwd: string) => (...args: string[]) =>
    execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' });

  it('asks the real git: core.hooksPath set to .githooks', async () => {
    const git = gitIn(project);
    git('init', '-q');
    git('config', 'core.hooksPath', '.githooks');
    expect(await hooksFolder(project)).toBe('.githooks');
  });

  // The project is a subfolder of its repo: a relative core.hooksPath is relative to the repo's top, not the project.
  describe('the project is a subfolder of the repo', () => {
    let sub: string;
    beforeEach(() => {
      sub = path.join(project, 'app');
      fs.mkdirSync(path.join(sub, '.githooks'), { recursive: true });
      gitIn(project)('init', '-q');
    });

    it('a relative core.hooksPath naming a folder inside the project gives it relative to the project', async () => {
      gitIn(project)('config', 'core.hooksPath', 'app/hooks');
      expect(await hooksFolder(sub)).toBe('hooks');
    });

    it("a relative core.hooksPath naming the repo's top-level folder is outside the project", async () => {
      gitIn(project)('config', 'core.hooksPath', '.githooks');
      expect(await hooksFolder(sub)).toBeNull();
    });

    it('the default .git/hooks is outside the project', async () => {
      expect(await hooksFolder(sub)).toBeNull();
    });
  });

  it('asks the real git: a folder that is not a repo gives null', async () => {
    // GIT_CEILING_DIRECTORIES is not needed: the temp folder is not inside a repo.
    expect(await hooksFolder(project)).toBeNull();
  });
});

describe('isHookPath', () => {
  const fold = process.platform === 'win32';
  const rows: [string, string | null, boolean][] = [
    ['.husky/pre-commit', null, true],
    ['.husky/_/husky.sh', null, true],
    ['.githooks/pre-push', null, true],
    ['./.husky/pre-commit', null, true],
    ['.husky\\pre-commit', null, true],
    ['lefthook.yml', null, true],
    ['sub/.pre-commit-config.yaml', null, true],
    ['.lefthook.yml', null, true],
    ['lefthook-local.yml', null, true],
    ['hooks/pre-commit', 'hooks', true],
    ['hooks/pre-commit', null, false],
    ['tools/hooks/x', 'tools/hooks', true],
    ['tools/hooksy/x', 'tools/hooks', false],
    ['src/a.ts', 'hooks', false],
    ['husky/pre-commit', null, false],
    ['src/.husky.ts', null, false],
    ['.husky-old/pre-commit', null, false],
    ['.githooks-old/pre-push', null, false],
    ['x.githooks/pre-push', null, false],
    ['lefthook.yaml', null, false],
    ['mylefthook.yml', null, false],
    ['.pre-commit-config.yml', null, false],
  ];
  for (const [rel, hooks, want] of rows) {
    it(`${rel} with hooks folder ${hooks} is ${want ? '' : 'not '}a hook`, () => {
      expect(isHookPath(rel, hooks, fold)).toBe(want);
    });
  }

  it('folds case on Windows only', () => {
    expect(isHookPath('.HUSKY/pre-commit', null, true)).toBe(true);
    expect(isHookPath('LEFTHOOK.YML', null, true)).toBe(true);
    expect(isHookPath('.HUSKY/pre-commit', null, false)).toBe(false);
  });
});
