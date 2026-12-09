import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { tmpHome } from '../../test/helpers.ts';
import { readJson } from './json-file.ts';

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
