import { describe, it, expect } from 'vitest';
import { effectiveRules, evaluateGate, matchesPattern } from './engine.ts';
import { isShellRuleTool } from './shell-tools.ts';
import type { GateRule } from '../../shared/types.ts';

const r = (tool: string, action: GateRule['action'], pattern?: string): GateRule => ({
  id: `${tool}-${pattern ?? ''}-${action}`, tool, action, ...(pattern ? { pattern } : {}),
});
const starter = ['git push', 'git merge', 'git rebase', 'git reset --hard'].map((p) => r('shell', 'ask', p));
const bash = (command: unknown, rules: GateRule[]) => evaluateGate({ toolName: 'Bash', toolInput: { command } }, rules);

describe('empty pattern', () => {
  it('blocks every Bash call, like no pattern', () => {
    for (const pattern of ['', '  ']) {
      expect(bash('ls -la', [r('Bash', 'block', pattern)]).action).toBe('block');
      expect(bash('git status', [r('Bash', 'block', pattern)]).action).toBe('block');
    }
  });
});

describe('evaluateGate table', () => {
  it('starter rules ask on git push', () => {
    const v = bash('git push origin main', starter);
    expect(v.action).toBe('ask');
    expect(v.rule?.pattern).toBe('git push');
  });
  it('npm test is allowed with no rule', () => {
    expect(bash('npm test', starter)).toEqual({ action: 'allow' });
  });
  it('project allow replaces personal ask', () => {
    const rules = effectiveRules([r('shell', 'ask', 'git push')], [r('shell', 'allow', 'git  push')]);
    expect(bash('git push', rules).action).toBe('allow');
  });
  it('project block on a narrower pattern wins', () => {
    const rules = effectiveRules([r('shell', 'ask', 'git push')], [r('shell', 'block', 'git push --force')]);
    const v = bash('git push --force', rules);
    expect(v.action).toBe('block');
    expect(v.rule?.pattern).toBe('git push --force');
  });
  it('rm -fr matches rm -rf', () => {
    expect(bash('rm -fr /tmp/x', [r('shell', 'block', 'rm -rf')]).action).toBe('block');
    expect(bash('rm -r -f /tmp/x', [r('shell', 'block', 'rm -rf')]).action).toBe('block');
    expect(bash('rm -r /tmp/x', [r('shell', 'block', 'rm -rf')]).action).toBe('allow');
  });
  it('windows path and .EXE', () => {
    // Unquoted backslashes are escapes in Bash, so the Bash form quotes the path.
    expect(bash('"C:\\Git\\cmd\\GIT.EXE" push', starter).action).toBe('ask');
    for (const toolName of ['PowerShell', 'Monitor']) {
      expect(evaluateGate({ toolName, toolInput: { command: 'C:\\Git\\cmd\\GIT.EXE push' } }, starter).action).toBe('ask');
    }
  });
  it('eval is unclear and asks', () => {
    const v = bash('eval "$(echo git push)"', starter);
    expect(v.action).toBe('ask');
    expect(v.unclear).toBe(true);
  });
  it('encoded PowerShell is opaque', () => {
    const v = evaluateGate({ toolName: 'PowerShell', toolInput: { command: 'powershell -enc ZQBjAGgAbwA=' } }, [r('shell', 'block', 'git merge')]);
    expect(v.action).toBe('ask');
    expect(v.unclear).toBe(true);
  });
  it('non-shell tool block', () => {
    expect(evaluateGate({ toolName: 'WebFetch', toolInput: {} }, [r('WebFetch', 'block')]).action).toBe('block');
  });
  it('prefix tool rule', () => {
    expect(evaluateGate({ toolName: 'mcp__github__create_issue', toolInput: {} }, [r('mcp__github__*', 'ask')]).action).toBe('ask');
  });
  it('Monitor with PowerShell-only form', () => {
    expect(evaluateGate({ toolName: 'Monitor', toolInput: { command: '& git push' } }, starter).action).toBe('ask');
  });
  it('pattern on a non-shell tool is ignored', () => {
    expect(evaluateGate({ toolName: 'WebFetch', toolInput: {} }, [r('WebFetch', 'block', 'x')]).action).toBe('allow');
  });
});

describe('fail-toward-ask', () => {
  it('missing or non-string command is opaque', () => {
    for (const c of [undefined, 42, null]) {
      const v = bash(c, starter);
      expect(v.action).toBe('ask');
      expect(v.unclear).toBe(true);
    }
  });
  it('unclear command not mentioning the program is allowed', () => {
    expect(bash('eval "echo hi"', [r('shell', 'ask', 'git push')]).action).toBe('allow');
  });
});

describe('R9 dynamic args', () => {
  const rules = [r('shell', 'ask', 'git push')];
  it('variable subcommand asks, unclear', () => {
    const v = bash('X=push; git $X', rules);
    expect(v.action).toBe('ask');
    expect(v.unclear).toBe(true);
  });
  it('block rule becomes ask', () => {
    const v = bash('X=push; git $X', [r('shell', 'block', 'git push')]);
    expect(v.action).toBe('ask');
    expect(v.unclear).toBe(true);
  });
  it('unrelated program with expansion is allowed', () => {
    expect(bash('echo $HOME', rules).action).toBe('allow');
  });
  it('xargs asks', () => {
    const v = bash('echo push | xargs git', rules);
    expect(v.action).toBe('ask');
    expect(v.unclear).toBe(true);
  });
});

describe('R10 unknown program is opaque', () => {
  const run = (toolName: string, command: string) => evaluateGate({ toolName, toolInput: { command } }, starter);
  const probes: [string, string][] = [
    ['Bash', '"$GIT_BIN" push origin main'],
    ['Bash', 'G=g; ${G}it push'],
    ['Bash', 'eval "$E push"'],
    ['Bash', 'trap "$H" EXIT'],
    ['Bash', 'bash -c "git $ACTION"'],
    ['PowerShell', '& $g push'],
    ['PowerShell', '. $p push'],
    ['PowerShell', 'iex "$c push"'],
    ['PowerShell', 'pwsh -Command "git $a"'],
  ];
  for (const [tool, cmd] of probes) {
    it(`${tool}: ${cmd}`, () => {
      const v = run(tool, cmd);
      expect(v.action).toBe('ask');
      expect(v.unclear).toBe(true);
    });
  }
});

it('trap with a literal handler is inspected', () => {
  expect(bash("trap 'git push' EXIT", starter).action).toBe('ask');
});

describe('isShellRuleTool', () => {
  it('knows shell tools only', () => {
    expect(isShellRuleTool('shell')).toBe(true);
    expect(isShellRuleTool('Monitor')).toBe(true);
    expect(isShellRuleTool('constructor')).toBe(false);
    expect(isShellRuleTool('Edit')).toBe(false);
  });
});

describe('matchesPattern', () => {
  it('subsequence and long flag =value', () => {
    expect(matchesPattern({ argv: ['git', '-C', '../x', 'push', 'origin'] }, 'git push')).toBe(true);
    expect(matchesPattern({ argv: ['git', 'push', '--force=yes'] }, 'git push --force')).toBe(true);
    expect(matchesPattern({ argv: ['git', 'push', '--force-with-lease'] }, 'git push --force')).toBe(false);
    expect(matchesPattern({ argv: ['git', 'push', 'x'] }, 'git reset')).toBe(false);
  });
  it('.cmd and .bat suffixes', () => {
    expect(matchesPattern({ argv: ['/usr/bin/NPM.cmd', 'publish'] }, 'npm publish')).toBe(true);
    expect(matchesPattern({ argv: ['deploy.bat', 'prod'] }, 'deploy prod')).toBe(true);
  });
});
