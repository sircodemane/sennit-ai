import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function tmpHome(): Promise<{ dir: string; cleanup(): Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-test-'));
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}
