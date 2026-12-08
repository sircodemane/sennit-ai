import { describe, expect, it } from 'vitest';
import { actionSummary, isFileTool, isKnownRuleTool, isShellRuleTool, ruleKey, shellToolKind, toolKey } from './tools.ts';

describe('shared tool names', () => {
  it('toolKey trims, lower-cases built-ins and keeps mcp__ names exact', () => {
    expect(toolKey(' WebFetch ')).toBe('webfetch');
    expect(toolKey('Shell')).toBe('shell');
    expect(toolKey(' mcp__GitHub__x ')).toBe('mcp__GitHub__x');
  });
  it('shellToolKind and isShellRuleTool ignore case', () => {
    expect(shellToolKind('bash')).toBe('bash');
    expect(shellToolKind('MONITOR')).toBe('both');
    expect(shellToolKind('Edit')).toBeUndefined();
    expect(isShellRuleTool('constructor')).toBe(false);
    expect(isShellRuleTool('shell')).toBe(true);
  });
  it('isKnownRuleTool accepts built-ins in any case, shell, mcp__ names and prefixes of built-ins', () => {
    for (const t of ['webfetch', 'Bash', 'shell', 'mcp__a__b', 'mcp__a__*', 'Web*']) expect(isKnownRuleTool(t)).toBe(true);
    for (const t of ['Shel', 'WebFech', 'zz*', '']) expect(isKnownRuleTool(t)).toBe(false);
  });
  it('ruleKey ignores case and a parked pattern on a non-shell tool', () => {
    expect(ruleKey({ tool: 'Shell', pattern: 'git  push' })).toBe(ruleKey({ tool: 'shell', pattern: 'git push' }));
    expect(ruleKey({ tool: 'WebFetch', pattern: 'parked' })).toBe(ruleKey({ tool: 'webfetch' }));
    expect(ruleKey({ tool: 'Bash', pattern: 'x' })).not.toBe(ruleKey({ tool: 'Bash' }));
  });
});

describe('actionSummary', () => {
  it('picks the command, path, description or first string', () => {
    expect(actionSummary('Bash', { command: 'git status' })).toBe('git status');
    expect(actionSummary('Edit', { file_path: 'a.ts', old_string: 'x' })).toBe('a.ts');
    expect(actionSummary('Agent', { prompt: 'p', description: 'd' })).toBe('d');
    expect(actionSummary('Grep', { n: 1, pattern: 'foo' })).toBe('foo');
    expect(actionSummary('Foo', null)).toBe('');
  });
});

describe('files group', () => {
  it('knows the files group', () => {
    expect(isKnownRuleTool('files')).toBe(true);
    expect(isShellRuleTool('files')).toBe(false);
    expect(ruleKey({ tool: 'Files', pattern: 'x' })).toBe(ruleKey({ tool: 'files' }));
  });
  it('isFileTool covers the file-editing tools, ignoring case', () => {
    for (const n of ['Write', 'Edit', 'NotebookEdit', 'MultiEdit', 'write']) expect(isFileTool(n)).toBe(true);
    for (const n of ['Read', 'Bash', 'files']) expect(isFileTool(n)).toBe(false);
  });
});
