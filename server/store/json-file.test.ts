import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { tmpHome } from '../../test/helpers.ts';
import { readJson, writeJsonAtomic } from './json-file.ts';

const homes: Array<{ cleanup(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((h) => h.cleanup()));
});
async function home() {
  const h = await tmpHome();
  homes.push(h);
  return h.dir;
}

describe('json-file', () => {
  it('round-trips, creating parent folders and leaving no tmp files', async () => {
    const dir = await home();
    const file = path.join(dir, 'a', 'b', 'x.json');
    await writeJsonAtomic(file, { n: 1, s: ['a'] });
    expect(await readJson(file, null)).toEqual({ n: 1, s: ['a'] });
    expect((await fs.readdir(path.dirname(file))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('overwrites an existing file', async () => {
    const dir = await home();
    const file = path.join(dir, 'x.json');
    await writeJsonAtomic(file, 1);
    await writeJsonAtomic(file, 2);
    expect(await readJson(file, 0)).toBe(2);
  });
  it('returns the fallback for a missing file', async () => {
    const dir = await home();
    expect(await readJson(path.join(dir, 'nope.json'), { d: true })).toEqual({ d: true });
  });
  it('throws naming the file for invalid JSON', async () => {
    const dir = await home();
    const file = path.join(dir, 'bad.json');
    await fs.writeFile(file, '{oops');
    await expect(readJson(file, null)).rejects.toThrow(/bad\.json/);
  });
});
