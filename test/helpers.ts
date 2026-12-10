import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function tmpHome(): Promise<{ dir: string; cleanup(): Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-test-'));
  // Windows may hold a folder for a moment after a process that ran in it has exited (EBUSY): retry, as Node advises.
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

const FAKE_CLAUDE = path.resolve(import.meta.dirname, 'fake-claude', 'fake-claude.mjs');
const SCENARIOS = path.resolve(import.meta.dirname, 'scenarios');

/** Launch spec that runs the scripted fake claude: `scenario` is a name under test/scenarios or an absolute path. */
export function fakeLaunch(
  scenario: string,
  extra: Record<string, string> = {},
): { command: string; prefixArgs: string[]; env: Record<string, string>; transcript: string } {
  const transcript = path.join(os.tmpdir(), `sennit-fake-${randomUUID()}.jsonl`);
  return {
    command: process.execPath,
    prefixArgs: [FAKE_CLAUDE],
    env: {
      FAKE_CLAUDE_SCENARIO: path.isAbsolute(scenario) ? scenario : path.join(SCENARIOS, scenario),
      FAKE_CLAUDE_TRANSCRIPT: transcript,
      ...extra,
    },
    transcript,
  };
}

/** Parse a fake-claude transcript (one JSON object per line). */
export async function readTranscript(file: string): Promise<any[]> {
  const text = await fs.readFile(file, 'utf8');
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}
