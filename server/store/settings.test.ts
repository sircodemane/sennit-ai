import { afterEach, describe, expect, it } from 'vitest';
import { openTestDb } from '../../test/db.ts';
import type { Db } from '../db/db.ts';
import { defaultSettings, loadSettings, saveSettings, settingsWriter, validateSettings } from './settings.ts';

const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
function testDb(): Db {
  const db = openTestDb();
  dbs.push(db);
  return db;
}
function seedRow(db: Db, doc: unknown): void {
  db.prepare('INSERT INTO settings (id, doc) VALUES (1, ?)').run(JSON.stringify(doc));
}

describe('defaultSettings', () => {
  it('has the starter gates and defaults', () => {
    const s = defaultSettings();
    expect(s.gates.personal.map((r) => [r.tool, r.pattern, r.action])).toEqual([
      ['shell', 'git push', 'ask'],
      ['shell', 'git merge', 'ask'],
      ['shell', 'git rebase', 'ask'],
      ['shell', 'git reset --hard', 'ask'],
    ]);
    expect(s.sleepAfterMinutes).toBe(30);
    expect(s.notifications.desktop).toBe(false);
    expect(s.claudePath).toBeNull();
  });
  it('returns fresh objects each call', () => {
    expect(defaultSettings()).not.toBe(defaultSettings());
    expect(defaultSettings().gates.personal[0].id).not.toBe(defaultSettings().gates.personal[0].id);
  });
});

describe('validateSettings', () => {
  it('accepts the defaults', () => {
    const s = defaultSettings();
    expect(validateSettings(s)).toEqual(s);
  });
  it('removes an empty or whitespace-only pattern (same as no pattern)', () => {
    const s = defaultSettings();
    s.gates.personal.push({ id: 'a', tool: 'Bash', pattern: '  ', action: 'block' });
    s.gates.projects.p = [{ id: 'b', tool: 'WebFetch', pattern: '', action: 'ask' }];
    const out = validateSettings(s);
    expect(out.gates.personal[4]).toEqual({ id: 'a', tool: 'Bash', action: 'block' });
    expect('pattern' in out.gates.personal[4]).toBe(false);
    expect(out.gates.projects.p[0]).toEqual({ id: 'b', tool: 'WebFetch', action: 'ask' });
  });
  it('rejects an unknown gate action', () => {
    const s = defaultSettings();
    (s.gates.personal[0] as { action: string }).action = 'nope';
    expect(() => validateSettings(s)).toThrow(/action/);
  });
  it('rejects a rule without tool', () => {
    const s = defaultSettings();
    s.gates.personal.push({ id: 'x', action: 'ask' } as never);
    expect(() => validateSettings(s)).toThrow(/tool/);
  });
  it('rejects a non-positive sleepAfterMinutes', () => {
    const s = defaultSettings();
    s.sleepAfterMinutes = 0;
    expect(() => validateSettings(s)).toThrow(/sleepAfterMinutes/);
  });
  it('rejects a pattern on a non-shell tool, accepts it on shell tools and wildcards', () => {
    const s = defaultSettings();
    s.gates.personal = [{ id: 'a', tool: 'Edit', pattern: 'x', action: 'ask' }];
    expect(() => validateSettings(s)).toThrow(/pattern/);
    for (const tool of ['shell', 'Bash', 'PowerShell', 'Monitor']) {
      s.gates.personal = [{ id: 'a', tool, pattern: 'x', action: 'ask' }];
      expect(() => validateSettings(s)).not.toThrow();
    }
    s.gates.personal = [{ id: 'a', tool: 'mcp__*', action: 'block' }];
    expect(() => validateSettings(s)).not.toThrow();
  });
  it('trims tool names, and accepts a pattern on a shell tool written in another case', () => {
    const s = defaultSettings();
    s.gates.personal = [
      { id: 'a', tool: 'WebFetch ', action: 'block' },
      { id: 'b', tool: 'bash', pattern: 'git push', action: 'ask' },
      { id: 'c', tool: ' Shell', pattern: 'rm -rf', action: 'block' },
    ];
    s.gates.projects = { p: [{ id: 'd', tool: '  mcp__github__create_issue ', action: 'ask' }] };
    const out = validateSettings(s);
    expect(out.gates.personal.map((r) => r.tool)).toEqual(['WebFetch', 'bash', 'Shell']);
    expect(out.gates.personal[1].pattern).toBe('git push');
    expect(out.gates.projects.p[0].tool).toBe('mcp__github__create_issue');
    s.gates.personal = [{ id: 'e', tool: '   ', action: 'ask' }];
    expect(() => validateSettings(s)).toThrow(/tool/);
  });
  it('validates project rules too', () => {
    const s = defaultSettings();
    s.gates.projects = { p: [{ id: 'a', tool: 'Edit', pattern: 'x', action: 'ask' }] };
    expect(() => validateSettings(s)).toThrow(/pattern/);
  });
  it('rejects non-objects', () => {
    expect(() => validateSettings(null)).toThrow();
    expect(() => validateSettings('x')).toThrow();
  });
});

describe('settingsWriter', () => {
  it('writes one at a time, each saving the settings current when it runs', async () => {
    const db = testDb();
    let current = defaultSettings();
    const write = settingsWriter(db, () => current);
    const first = write();
    current = { ...defaultSettings(), sleepAfterMinutes: 7 };
    const second = write();
    await Promise.all([first, second]);
    expect((await loadSettings(db)).sleepAfterMinutes).toBe(7);
  });
});

describe('load/saveSettings', () => {
  it('missing settings row gives defaults', async () => {
    const db = testDb();
    const s = await loadSettings(db);
    expect(s.sleepAfterMinutes).toBe(30);
    expect(s.gates.personal).toHaveLength(4);
  });
  it('fills missing keys from defaults', async () => {
    const db = testDb();
    seedRow(db, { sleepAfterMinutes: 5 });
    const s = await loadSettings(db);
    expect(s.sleepAfterMinutes).toBe(5);
    expect(s.notifications.desktop).toBe(false);
    expect(s.gates.personal).toHaveLength(4);
    expect(s.cache.models).toBeNull();
  });
  it('settings round-trip through the database', async () => {
    const db = testDb();
    const s = defaultSettings();
    s.sleepAfterMinutes = 12;
    s.gates.personal = [];
    await saveSettings(db, s);
    expect(await loadSettings(db)).toEqual(s);
  });
});

describe('appearance', () => {
  it('loads settings without appearance as System and Lagoon', async () => {
    const db = testDb();
    seedRow(db, { sleepAfterMinutes: 5 });
    expect((await loadSettings(db)).appearance).toEqual({ theme: 'system', accent: 'lagoon' });
  });
  it('rejects an unknown theme or accent', () => {
    expect(() => validateSettings({ ...defaultSettings(), appearance: { theme: 'sepia', accent: 'lagoon' } })).toThrow(/appearance/);
    expect(() => validateSettings({ ...defaultSettings(), appearance: { theme: 'dark', accent: 'teal' } })).toThrow(/appearance/);
  });
  it('accepts the Moss, Brick and Blossom accents', () => {
    for (const accent of ['moss', 'brick', 'blossom']) {
      expect(validateSettings({ ...defaultSettings(), appearance: { theme: 'dark', accent } }).appearance.accent).toBe(accent);
    }
  });
  it('names every accent when it rejects one', () => {
    expect(() => validateSettings({ ...defaultSettings(), appearance: { theme: 'dark', accent: 'teal' } })).toThrow(
      'appearance.accent must be lagoon, iris, marigold, moss, brick or blossom',
    );
  });
  it('has launch options off by default, also for a file without them', async () => {
    expect(defaultSettings().launch).toEqual({ thinkingSummaries: false, promptSuggestions: false });
    const db = testDb();
    seedRow(db, { sleepAfterMinutes: 5 });
    expect((await loadSettings(db)).launch).toEqual({ thinkingSummaries: false, promptSuggestions: false });
    const { launch: _l, ...rest } = defaultSettings();
    expect(validateSettings(rest).launch).toEqual({ thinkingSummaries: false, promptSuggestions: false });
  });
  it('keeps only the known launch options', () => {
    const launch = { thinkingSummaries: true, promptSuggestions: false, permissionMode: 'bypassPermissions', command: 'evil' };
    expect(validateSettings({ ...defaultSettings(), launch }).launch).toEqual({ thinkingSummaries: true, promptSuggestions: false });
  });
  it('rejects a launch option that is not true or false', () => {
    expect(() => validateSettings({ ...defaultSettings(), launch: { thinkingSummaries: 'yes', promptSuggestions: false } })).toThrow('launch.thinkingSummaries must be true or false');
    expect(() => validateSettings({ ...defaultSettings(), launch: { thinkingSummaries: false, promptSuggestions: 1 } })).toThrow('launch.promptSuggestions must be true or false');
  });
  it('fills a missing appearance when validating', () => {
    const { appearance: _a, ...rest } = defaultSettings();
    expect(validateSettings(rest).appearance).toEqual({ theme: 'system', accent: 'lagoon' });
  });
});

describe('built-in gate rules are never stored', () => {
  it('rejects a rule with a reason or a builtin: id', () => {
    const a = defaultSettings();
    a.gates.personal.push({ id: 'x', tool: 'Skill', action: 'block', reason: 'nope' });
    expect(() => validateSettings(a)).toThrow(/reason/);
    const b = defaultSettings();
    b.gates.projects.p = [{ id: 'builtin:skill', tool: 'Skill', action: 'block' }];
    expect(() => validateSettings(b)).toThrow(/builtin/);
  });
});

describe('loading a file that holds reserved rules', () => {
  it('drops builtin: rules and strips reason instead of refusing', () => {
    const s = defaultSettings();
    const before = s.gates.personal.length;
    s.gates.personal.push({ id: 'builtin:skill', tool: 'Skill', action: 'block' }, { id: 'y', tool: 'Skill', action: 'ask', reason: 'x' });
    s.gates.projects.p = [{ id: 'builtin:files', tool: 'files', action: 'block' }];
    const out = validateSettings(s, { lenient: true });
    expect(out.gates.personal).toHaveLength(before + 1);
    expect(out.gates.personal[before]).toEqual({ id: 'y', tool: 'Skill', action: 'ask' });
    expect(out.gates.projects.p).toEqual([]);
  });
});

describe('workflow settings', () => {
  it('default, validate and survive a missing key', async () => {
    expect(defaultSettings().workflow).toEqual({ gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} });
    const s = defaultSettings();
    expect(() => validateSettings({ ...s, workflow: { ...s.workflow, gates: { planReview: 'maybe', taskReview: 'off' } } })).toThrow(/planReview/);
    expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { gates: { taskReview: 'robots' } } } } })).toThrow(/taskReview/);
    expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { setupCommand: 7 } } } })).toThrow(/setupCommand/);
    const { workflow: _w, ...old } = s;
    expect(validateSettings(old, { lenient: true }).workflow).toEqual(defaultSettings().workflow);
  });
  it('keeps pushBack globally and per project, and rejects an unknown value', () => {
    const s = defaultSettings();
    const w = { gates: { ...s.workflow.gates, pushBack: 'ask' }, projects: { p: { gates: { pushBack: 'off' } } } };
    const out = validateSettings({ ...s, workflow: w }).workflow;
    expect(out.gates.pushBack).toBe('ask');
    expect(out.projects.p.gates?.pushBack).toBe('off');
    expect(() => validateSettings({ ...s, workflow: { ...s.workflow, gates: { ...s.workflow.gates, pushBack: 'sometimes' } } })).toThrow(/pushBack must be auto, ask or off/);
    expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { gates: { pushBack: 'sometimes' } } } } })).toThrow(/pushBack must be auto, ask or off/);
  });
  it('accepts dependencyStart auto/ask and rejects others', () => {
    const s = defaultSettings();
    const ok = validateSettings({ ...s, workflow: { gates: { ...s.workflow.gates, dependencyStart: 'ask' }, projects: { p: { gates: { dependencyStart: 'auto' } } } } }).workflow;
    expect(ok.gates.dependencyStart).toBe('ask');
    expect(ok.projects.p.gates?.dependencyStart).toBe('auto');
    expect(() => validateSettings({ ...s, workflow: { gates: { ...s.workflow.gates, dependencyStart: 'off' }, projects: {} } })).toThrow(/dependencyStart must be auto or ask/);
    expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { gates: { dependencyStart: 'off' } } } } })).toThrow(/dependencyStart must be auto or ask/);
  });
  it('accepts absorbChanges and taskRequests auto/ask and rejects others', () => {
    const s = defaultSettings();
    const ok = validateSettings({ ...s, workflow: { gates: { ...s.workflow.gates, absorbChanges: 'ask', taskRequests: 'auto' }, projects: { p: { gates: { absorbChanges: 'auto', taskRequests: 'ask' } } } } }).workflow;
    expect(ok.gates).toMatchObject({ absorbChanges: 'ask', taskRequests: 'auto' });
    expect(ok.projects.p.gates).toMatchObject({ absorbChanges: 'auto', taskRequests: 'ask' });
    expect(() => validateSettings({ ...s, workflow: { gates: { ...s.workflow.gates, absorbChanges: 'off' }, projects: {} } })).toThrow(/absorbChanges must be auto or ask/);
    expect(() => validateSettings({ ...s, workflow: { gates: s.workflow.gates, projects: { p: { gates: { taskRequests: 'off' } } } } })).toThrow(/taskRequests must be auto or ask/);
  });
  it('fills pushBack for stored settings that lack it', () => {
    const s = defaultSettings();
    const old = { ...s, workflow: { gates: { planReview: 'auto', taskReview: 'off' }, projects: {} } };
    expect(validateSettings(old).workflow.gates).toEqual({ planReview: 'auto', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' });
  });
  it('drops unknown keys inside workflow', () => {
    const s = defaultSettings();
    const w = { gates: { ...s.workflow.gates, extra: 1 }, extra: 2, projects: { p: { setupCommand: 'npm i', gates: { planReview: 'auto' }, extra: 3 } } };
    expect(validateSettings({ ...s, workflow: w }).workflow).toEqual({
      gates: s.workflow.gates, projects: { p: { setupCommand: 'npm i', gates: { planReview: 'auto' } } },
    });
  });
  it('loads a file without workflow', async () => {
    const db = testDb();
    expect((await loadSettings(db)).workflow).toEqual(defaultSettings().workflow);
  });
});
