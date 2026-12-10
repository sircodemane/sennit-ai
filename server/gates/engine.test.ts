import { describe, it, expect } from 'vitest';
import { effectiveRules, evaluateGate, matchesPattern } from './engine.ts';
import { isShellRuleTool } from '../../shared/tools.ts';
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

describe('an unclear ask names no single rule', () => {
  it('an opaque command asks without naming any rule', () => {
    const v = evaluateGate({ toolName: 'PowerShell', toolInput: { command: '& $tool push' } }, starter);
    expect(v).toEqual({ action: 'ask', unclear: true });
  });
  it('dynamic arguments list the rules for that program as candidates', () => {
    const rules = [...starter, r('shell', 'ask', 'npm publish')];
    expect(bash('X=push; git $X', rules)).toEqual({ action: 'ask', unclear: true, candidates: starter });
  });
  it('a clear match still wins and names its rule', () => {
    expect(bash('X=push; git $X; git merge main', starter)).toEqual({ action: 'ask', rule: starter[1] });
  });
});

describe('PowerShell status strings', () => {
  it('an agent command ending in "exit=$LASTEXITCODE" is allowed under the starter rules', () => {
    const command =
      'Set-Location D:/projects/sennit/.claude/worktrees/sqlite-store; npx vitest run server/app.test.ts server/cli.test.ts 2>&1 | Select-Object -Last 8; node server/cli.ts import-check D:/projects/sennit/.claude/worktrees/sqlite-store/nope-xyz; "exit=$LASTEXITCODE"; npx tsc --noEmit -p tsconfig.json; "tsc=$LASTEXITCODE"';
    expect(evaluateGate({ toolName: 'PowerShell', toolInput: { command } }, starter)).toEqual({ action: 'allow' });
  });
});

describe('matchesPattern', () => {
  it('subsequence and long flag =value', () => {
    expect(matchesPattern({ argv: ['git', '-C', '../x', 'push', 'origin'] }, 'git push')).toBe(true);
    expect(matchesPattern({ argv: ['git', 'push', '--force=yes'] }, 'git push --force')).toBe(true);
    expect(matchesPattern({ argv: ['git', 'push', '--force-with-lease'] }, 'git push --force')).toBe(false);
    expect(matchesPattern({ argv: ['git', 'push', 'x'] }, 'git reset')).toBe(false);
  });
  it('anchors the subcommand: a later argument with the same word is not the subcommand', () => {
    expect(matchesPattern({ argv: ['git', 'stash', 'push', '-m', 'tmp'] }, 'git push')).toBe(false);
    expect(matchesPattern({ argv: ['git', 'stash', 'show', 'reset', '--hard'] }, 'git reset --hard')).toBe(false);
    expect(matchesPattern({ argv: ['npm', 'run', 'publish'] }, 'npm publish')).toBe(false);
  });
  it('options before the subcommand are skipped, with the value an option may take', () => {
    expect(matchesPattern({ argv: ['git', '-C', 'dir', 'push', 'origin'] }, 'git push')).toBe(true);
    expect(matchesPattern({ argv: ['git', 'push', '-f'] }, 'git push')).toBe(true);
    expect(matchesPattern({ argv: ['git', '-c', 'user.name=x', 'push'] }, 'git push')).toBe(true);
    expect(matchesPattern({ argv: ['git', '--git-dir=.git', 'push'] }, 'git push')).toBe(true);
    // an option Sennit doesn't know may take a value: still matched (asking is the safe side)
    expect(matchesPattern({ argv: ['docker', '-H', 'host', 'rm', '-f', 'x'] }, 'docker rm -f')).toBe(true);
    expect(matchesPattern({ argv: ['npm', '--prefix', 'web', 'publish'] }, 'npm publish')).toBe(true);
  });
  it('a pattern whose second word is an option is not anchored', () => {
    expect(matchesPattern({ argv: ['rm', 'x', '-rf'] }, 'rm -rf')).toBe(true);
  });
  it('the starter rules no longer ask on git stash push', () => {
    expect(bash('git stash push -m tmp', starter)).toEqual({ action: 'allow' });
  });
  it('.cmd and .bat suffixes', () => {
    expect(matchesPattern({ argv: ['/usr/bin/NPM.cmd', 'publish'] }, 'npm publish')).toBe(true);
    expect(matchesPattern({ argv: ['deploy.bat', 'prod'] }, 'deploy prod')).toBe(true);
  });
});

describe('F2 rule tool names: trimmed, case-insensitive for built-ins and shell, exact for mcp__', () => {
  it('a wrong-case or padded tool name still fires', () => {
    expect(bash('ls', [r('bash', 'block')]).action).toBe('block');
    expect(bash('ls', [r('BASH ', 'block')]).action).toBe('block');
    expect(bash('ls', [r('Shell', 'block')]).action).toBe('block');
    expect(bash('git push', [r(' SHELL', 'ask', 'git push')]).action).toBe('ask');
    expect(bash('git push', [r('bash', 'ask', 'git push')]).action).toBe('ask');
    expect(evaluateGate({ toolName: 'WebFetch', toolInput: {} }, [r('WebFetch ', 'block')]).action).toBe('block');
    expect(evaluateGate({ toolName: 'WebFetch', toolInput: {} }, [r('webfetch', 'block')]).action).toBe('block');
    expect(evaluateGate({ toolName: 'PowerShell', toolInput: { command: 'git push' } }, [r('powershell', 'ask', 'git push')]).action).toBe('ask');
    expect(evaluateGate({ toolName: 'WebSearch', toolInput: {} }, [r('web*', 'ask')]).action).toBe('ask');
  });
  it('mcp__ names stay exact', () => {
    const call = { toolName: 'mcp__github__create_issue', toolInput: {} };
    expect(evaluateGate(call, [r('mcp__GitHub__create_issue', 'block')]).action).toBe('allow');
    expect(evaluateGate(call, [r('MCP__github__create_issue', 'block')]).action).toBe('allow');
    expect(evaluateGate(call, [r(' mcp__github__create_issue ', 'block')]).action).toBe('block');
    expect(evaluateGate(call, [r('mcp__GitHub__*', 'block')]).action).toBe('allow');
  });
  it('a project rule overrides a personal one whatever the case of its tool', () => {
    const rules = effectiveRules([r('shell', 'ask', 'git push')], [r('Shell', 'allow', 'git push')]);
    expect(rules).toHaveLength(1);
    expect(bash('git push', rules).action).toBe('allow');
  });
  it('isShellRuleTool is case-insensitive and trims', () => {
    expect(isShellRuleTool('bash')).toBe(true);
    expect(isShellRuleTool(' SHELL ')).toBe(true);
    expect(isShellRuleTool('monitor')).toBe(true);
    expect(isShellRuleTool('webfetch')).toBe(false);
  });
});

describe('M2 Monitor without a command field', () => {
  const monitor = (toolInput: unknown, rules: GateRule[]) => evaluateGate({ toolName: 'Monitor', toolInput }, rules);
  it('matches no pattern rule and is not opaque', () => {
    expect(monitor({ ws: { url: 'ws://x' }, description: 'd' }, starter)).toEqual({ action: 'allow' });
  });
  it('a pattern-less Monitor or shell rule still applies', () => {
    expect(monitor({ description: 'd' }, [r('Monitor', 'block')]).action).toBe('block');
    expect(monitor({ description: 'd' }, [r('shell', 'ask')]).action).toBe('ask');
  });
  it('a non-string command is still opaque, and Bash without a command still asks', () => {
    expect(monitor({ command: 42 }, starter)).toMatchObject({ action: 'ask', unclear: true });
    expect(evaluateGate({ toolName: 'Bash', toolInput: {} }, starter)).toMatchObject({ action: 'ask', unclear: true });
  });
});

describe('M3 program names: the splitters and the engine strip the same suffixes', () => {
  it('a shell or wrapper with .cmd/.bat/.com suffix is still seen through', () => {
    expect(bash('bash.CMD -c "git push"', starter).action).toBe('ask');
    expect(bash('sudo.com git push', starter).action).toBe('ask');
    expect(bash('git.COM push', starter).action).toBe('ask');
    expect(evaluateGate({ toolName: 'PowerShell', toolInput: { command: 'pwsh.cmd -c "git push"' } }, starter).action).toBe('ask');
  });
});

describe('F3 splitter gaps never allow under a git push: ask rule', () => {
  const rules = [r('shell', 'ask', 'git push')];
  const run = (toolName: string, command: string) => evaluateGate({ toolName, toolInput: { command } }, rules);
  const cases: Array<[string, string]> = [
    // Bash: ANSI-C escapes and globs in the program word
    ['Bash', "$'\\x67it' push"],
    ['Bash', "$'\\147it' push"],
    ['Bash', 'gi? push'],
    ['Bash', 'g*t push'],
    ['Bash', '/usr/bin/gi[t] push'],
    // Bash: coproc is a wrapper
    ['Bash', 'coproc git push'],
    ['Bash', 'coproc { git push; }'],
    ['Bash', 'coproc PUSHER { git push; }'],
    // a shell or interpreter fed by a pipe or redirect with no command body
    ['Bash', 'echo "git push" | cmd'],
    ['Bash', 'cmd < push.txt; echo git'],
    ['Bash', 'echo "git push" | bash'],
    ['Bash', 'echo "git push" | sh'],
    ['Bash', 'echo "git push" | zsh'],
    ['Bash', 'echo "git push" | pwsh'],
    ['Bash', 'echo "git push" | powershell'],
    ['Bash', 'cmd /c %G%it push'],
    // PowerShell
    ['PowerShell', 'Set-Alias g git; g push'],
    ['PowerShell', 'New-Alias g git; g push'],
    ['PowerShell', 'sal g git; g push'],
    ['PowerShell', 'nal g git; g push'],
    ['PowerShell', "$ExecutionContext.InvokeCommand.InvokeScript('git push')"],
    ['PowerShell', "$x.InvokeScript('git push')"],
    ['PowerShell', "$ExecutionContext.InvokeCommand.NewScriptBlock('git push').Invoke()"],
    ['PowerShell', '"git push" | cmd'],
    ['PowerShell', '"git push" | bash'],
    ['PowerShell', '"git push" | sh'],
    ['PowerShell', '"git push" | zsh'],
    ['PowerShell', '"git push" | pwsh'],
    ['PowerShell', '"git push" | powershell'],
    ['PowerShell', 'cmd /c %G%it push'],
    ['PowerShell', 'cmd /v:on /c "set G=git&& !G! push"'],
  ];
  for (const [tool, cmd] of cases) {
    it(`${tool}: ${cmd}`, () => {
      expect(run(tool, cmd).action).toBe('ask');
    });
  }

  // These hide the program entirely, so they must be opaque: they ask even for a rule they never mention.
  const opaque: Array<[string, string]> = [
    ['Bash', 'gi? status'],
    ['Bash', 'g*t status'],
    ['Bash', '/usr/bin/gi[t] status'],
    ['Bash', 'cmd /c %G%it status'],
    ['PowerShell', 'cmd /c %G%it status'],
    ['PowerShell', 'cmd /v:on /c "!G! status"'],
    ['PowerShell', 'Start-Process $g -ArgumentList push'],
    ['PowerShell', 'Start-Process -FilePath $g -ArgumentList push'],
    ['PowerShell', 'Start-Process -FilePath ($env:G) -ArgumentList push'],
    ['PowerShell', 'Start-Process -FilePath:$g -ArgumentList push'],
    ['PowerShell', 'Start-Process -Wait $(Get-G) push'],
    ['PowerShell', 'saps $g push'],
    ['PowerShell', 'start ($env:G) push'],
  ];
  for (const [tool, cmd] of opaque) {
    it(`opaque ${tool}: ${cmd}`, () => {
      const v = evaluateGate({ toolName: tool, toolInput: { command: cmd } }, [r('shell', 'ask', 'npm publish')]);
      expect(v).toMatchObject({ action: 'ask', unclear: true });
    });
  }

  it('decoded ANSI-C program words match exactly; ordinary commands stay allowed', () => {
    expect(run('Bash', "$'\\x67it' push")).toMatchObject({ action: 'ask', rule: { pattern: 'git push' } });
    expect(run('Bash', "$'\\x67it' push").unclear).toBeUndefined();
    expect(run('Bash', "git $'\\x70ush'").action).toBe('ask');
    expect(run('Bash', "$'\\x67it' status").action).toBe('allow');
    expect(run('Bash', '[[ -n x ]] && echo ok').action).toBe('allow');
    expect(run('Bash', '[ -f x ] && ls *.txt').action).toBe('allow');
    expect(run('Bash', 'cmd /c "echo 50%"').action).toBe('allow');
    expect(run('PowerShell', 'Start-Process notepad -ArgumentList x.txt').action).toBe('allow');
    expect(run('PowerShell', 'Start-Process -FilePath "notepad" -Wait').action).toBe('allow');
  });
});

describe('files group', () => {
  const ask: GateRule = { id: 'f', tool: 'files', action: 'ask' };
  const call = (toolName: string, rules: GateRule[], toolInput: unknown = {}) =>
    evaluateGate({ toolName, toolInput, toolUseId: 't' } as never, rules).action;
  it.each(['Write', 'Edit', 'NotebookEdit', 'MultiEdit', 'edit'])('matches %s', (tool) => {
    expect(call(tool, [ask])).toBe('ask');
  });
  it('does not match Read or Bash', () => {
    expect(call('Read', [ask])).toBe('allow');
    expect(call('Bash', [ask], { command: 'echo > x' })).toBe('allow');
  });
  it('strictest wins against a single-tool rule', () => {
    const rules: GateRule[] = [ask, { id: 'w', tool: 'Write', action: 'block' }];
    expect(call('Write', rules)).toBe('block');
    expect(call('Edit', rules)).toBe('ask');
  });
});
