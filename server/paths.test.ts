import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { tmpHome } from '../test/helpers.ts';
import { sennitHome, sessionDir, samePath, canonicalPath } from './paths.ts';

describe('sennitHome', () => {
  it('uses SENNIT_HOME resolved', () => {
    expect(sennitHome({ SENNIT_HOME: '/x' })).toBe(path.resolve('/x'));
  });
  it('defaults to ~/.sennit', () => {
    expect(sennitHome({})).toBe(path.join(os.homedir(), '.sennit'));
  });
});

describe('sessionDir', () => {
  it('joins sessions/<id> under home', () => {
    expect(sessionDir('/h', 'abc')).toBe(path.join('/h', 'sessions', 'abc'));
  });
});

describe('samePath', () => {
  it('ignores case, separators and trailing slash on win32', () => {
    expect(samePath('C:\\Repo\\a', 'c:/repo/a/', 'win32')).toBe(true);
  });
  it('is case sensitive on linux', () => {
    expect(samePath('/Repo/a', '/repo/a', 'linux')).toBe(false);
  });
  it('ignores trailing separators everywhere', () => {
    expect(samePath('/repo/a/', '/repo/a', 'linux')).toBe(true);
    expect(samePath('/repo/a', '/repo/a/', 'darwin')).toBe(true);
  });
});

describe('canonicalPath', () => {
  it('resolves a link to its target, and returns a missing path resolved', async () => {
    const h = await tmpHome();
    try {
      const target = path.join(h.dir, 'target');
      const link = path.join(h.dir, 'link');
      await fs.mkdir(target);
      await fs.symlink(target, link, 'junction');
      expect(await canonicalPath(link)).toBe(await fs.realpath(target));
      const missing = path.join(h.dir, 'nope', '..', 'gone');
      expect(await canonicalPath(missing)).toBe(path.resolve(missing));
    } finally {
      await h.cleanup();
    }
  });
});
