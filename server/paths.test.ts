import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { sennitHome, sessionDir, samePath } from './paths.ts';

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
