import { describe, expect, it } from 'vitest';
import { isKnownRuleTool, isShellRuleTool, ruleKey, shellToolKind, toolKey } from './tools.ts';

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
