import { describe, it, expect } from 'vitest';
import { splitPowerShell } from './split-powershell.ts';

type Row = {
  name: string;
  cmd: string;
  exact?: string[][];
  contains?: string[][];
  unclear?: 'no' | 'partial' | 'opaque';
  noProgram?: string[];
  /** [program, expected dynamicArgs] checked on the last command with that program */
  dynamic?: Array<[string, boolean]>;
};

const rows: Row[] = [
  // brief rows
  { name: 'semicolon', cmd: 'git push; Write-Host done', exact: [['git', 'push'], ['Write-Host', 'done']], unclear: 'no' },
  {
    name: 'call operator',
    cmd: "& 'C:\\Program Files\\Git\\cmd\\git.exe' push",
    exact: [['C:\\Program Files\\Git\\cmd\\git.exe', 'push']],
    unclear: 'no',
  },
  { name: 'iex', cmd: "iex 'git push'", unclear: 'partial' },
  { name: 'pwsh -Command', cmd: 'pwsh -NoProfile -Command "git push"', contains: [['git', 'push']] },
  { name: 'powershell -enc', cmd: 'powershell -enc ZwBpAHQA', unclear: 'opaque' },
  { name: 'escaped quotes', cmd: 'Write-Host `"x`" ; git merge', contains: [['git', 'merge']] },
  { name: 'cmd /c', cmd: 'cmd /c git push', unclear: 'partial' },

  // operators
  { name: 'pipe', cmd: 'Get-Content x | Select-String y', exact: [['Get-Content', 'x'], ['Select-String', 'y']] },
  { name: '&&', cmd: 'git add . && git push', exact: [['git', 'add', '.'], ['git', 'push']] },
  { name: '||', cmd: 'a||b', exact: [['a'], ['b']] },
  { name: 'newline', cmd: 'a\r\nb\nc', exact: [['a'], ['b'], ['c']] },
  { name: 'backtick continuation', cmd: 'git `\n push', exact: [['git', 'push']] },
  { name: 'comment', cmd: 'git status # && git push', exact: [['git', 'status']] },
  { name: 'block comment', cmd: 'git <# && x #> status', exact: [['git', 'status']] },
  { name: 'background &', cmd: 'a & b', exact: [['a'], ['b']] },
  { name: 'quoted operators', cmd: "Write-Host 'a; git push' \"b | c\"", exact: [['Write-Host', 'a; git push', 'b | c']], unclear: 'no' },

  // quoting
  { name: 'doubled single quote', cmd: "Write-Host 'it''s'", exact: [['Write-Host', "it's"]] },
  { name: 'doubled double quote', cmd: 'Write-Host "a""b"', exact: [['Write-Host', 'a"b']] },
  { name: 'backslash is literal', cmd: "git add C:\\x\\y", exact: [['git', 'add', 'C:\\x\\y']] },
  { name: 'escaped dollar', cmd: 'Write-Host "`$x"', exact: [['Write-Host', '$x']], unclear: 'no' },
  { name: 'smart quotes', cmd: 'git commit -m “hi there”', exact: [['git', 'commit', '-m', 'hi there']] },
  { name: 'unterminated quote', cmd: "git push 'x", contains: [['git', 'push', 'x']], unclear: 'partial' },
  { name: 'here-string', cmd: "Write-Host @'\na; git push\n'@\ngit status", exact: [['Write-Host', 'a; git push'], ['git', 'status']], unclear: 'no' },
  { name: 'expandable here-string runs subexpression', cmd: 'Write-Host @"\n$(git push)\n"@', contains: [['git', 'push']] },

  // recursion
  { name: 'subexpression', cmd: 'Write-Host $(git push)', contains: [['git', 'push'], ['Write-Host', '$(git push)']] },
  { name: 'subexpression in dq', cmd: 'Write-Host "x $(git push) y"', contains: [['git', 'push']] },
  { name: 'nested subexpression', cmd: 'echo $(echo $(git push))', contains: [['git', 'push']] },
  { name: 'script block', cmd: 'ForEach-Object { git push }', contains: [['git', 'push']] },
  { name: 'call script block', cmd: '& { git push; git merge }', contains: [['git', 'push'], ['git', 'merge']] },
  { name: 'if statement', cmd: 'if (git diff --quiet) { git push } else { git pull }', contains: [['git', 'diff', '--quiet'], ['git', 'push'], ['git', 'pull']] },
  { name: 'array subexpression', cmd: '@(git status).Count', contains: [['git', 'status']] },
  { name: 'unbalanced paren', cmd: 'Write-Host (git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'unbalanced block', cmd: 'ForEach-Object { git push', contains: [['git', 'push']], unclear: 'partial' },

  // variables and call operator
  { name: 'call with variable', cmd: '& $git push', unclear: 'opaque', noProgram: ['$git'] },
  { name: 'call with double quoted program', cmd: '& "git" push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'dot source', cmd: '. ./profile.ps1', exact: [['./profile.ps1']] },
  { name: 'assignment from command', cmd: '$out = git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'attached assignment', cmd: '$out=git push', unclear: 'partial' },
  { name: 'assignment only', cmd: '$x = 5', exact: [['5']], unclear: 'no' },
  { name: 'expression statement is not unclear', cmd: '$x.Foo()', unclear: 'no' },
  { name: 'quoted string statement prints, runs nothing', cmd: '"exit=$LASTEXITCODE"', exact: [], unclear: 'no' },
  { name: 'quoted string with ${env:} prints', cmd: '"path=${env:PATH}"', exact: [], unclear: 'no' },
  { name: 'quoted string after a command', cmd: 'npx tsc --noEmit; "tsc=$LASTEXITCODE"', exact: [['npx', 'tsc', '--noEmit']], unclear: 'no' },
  { name: 'quoted string statement still runs its subexpression', cmd: '"$(git push)"', contains: [['git', 'push']] },
  { name: 'call operator on a quoted string stays opaque', cmd: '& "$tool" x', unclear: 'opaque' },
  { name: 'dot-sourcing a quoted string stays opaque', cmd: '. "$script"', unclear: 'opaque' },
  { name: 'program with expansion', cmd: 'git$x push', unclear: 'opaque', noProgram: ['git$x'] },
  { name: 'variable in argument is fine', cmd: 'git push $remote', exact: [['git', 'push', '$remote']], unclear: 'no', dynamic: [['git', true]] },
  { name: 'redirect dropped', cmd: 'git push 2>&1 > out.txt', exact: [['git', 'push']], unclear: 'no' },

  // dynamic execution
  { name: 'Invoke-Expression', cmd: 'Invoke-Expression "git push"', unclear: 'partial', contains: [['git', 'push']] },
  { name: 'Start-Process', cmd: 'Start-Process git -ArgumentList push', unclear: 'partial' },
  { name: 'case-insensitive', cmd: 'IEX "x"', unclear: 'partial' },
  { name: 'pwsh -c', cmd: "pwsh -c 'git push; git merge'", contains: [['git', 'push'], ['git', 'merge']] },
  { name: 'powershell.exe path and ExecutionPolicy', cmd: 'C:\\Windows\\powershell.exe -ep Bypass -Command git push', contains: [['git', 'push']] },
  { name: 'pwsh -Command with expansion', cmd: 'pwsh -Command "git $x"', unclear: 'opaque' },
  { name: 'pwsh -e', cmd: 'pwsh -e ZwBpAHQA', unclear: 'opaque' },
  { name: 'pwsh -EncodedCommand', cmd: 'pwsh -NoProfile -EncodedCommand ZwBpAHQA', unclear: 'opaque' },
  { name: 'pwsh -ec', cmd: 'pwsh -ec ZwBpAHQA', unclear: 'opaque' },
  { name: 'pwsh -File is not unclear', cmd: 'pwsh -NoProfile -File build.ps1 -c', unclear: 'no' },
  { name: 'piped into pwsh', cmd: 'echo x | pwsh', unclear: 'partial' },
  { name: 'cmd /c recurses', cmd: 'cmd /c "git push && dir"', unclear: 'partial', contains: [['git', 'push'], ['dir']] },
  { name: 'empty', cmd: '', exact: [], unclear: 'no' },

  // review round 1: switching shells and sudo
  { name: 'bash -c from PowerShell', cmd: 'bash -c "git push"', contains: [['git', 'push']] },
  { name: 'bash.exe -c literal', cmd: "bash.exe -lc 'git push'", contains: [['git', 'push']] },
  { name: 'bash -c with PowerShell expansion', cmd: 'bash -c "git $x"', unclear: 'opaque' },
  { name: 'wsl', cmd: 'wsl git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'wsl with options and bash -c', cmd: "wsl -d Ubuntu bash -c 'git push'", contains: [['git', 'push']], unclear: 'partial' },
  { name: 'sudo', cmd: 'sudo git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'sudo --inline', cmd: 'sudo --inline git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'unknown sudo option', cmd: 'sudo -Z git push', unclear: 'partial' },
  { name: 'sudo with variable program', cmd: 'sudo $git push', unclear: 'opaque', noProgram: ['$git'] },
  { name: 'sudo with parenthesized program', cmd: 'sudo (git) push', unclear: 'opaque' },
  { name: 'piped into bash', cmd: 'echo x | bash', unclear: 'partial' },

  // dynamicArgs (ruling R9)
  { name: 'dynamic via variable', cmd: '$a = "push"; git $a', unclear: 'no', dynamic: [['git', true]] },
  { name: 'dynamic via subexpression', cmd: 'git $(echo push)', dynamic: [['git', true]] },
  { name: 'dynamic via splatting', cmd: 'git @args', dynamic: [['git', true]] },
  { name: 'dynamic via dq variable', cmd: 'git "$a"', dynamic: [['git', true]] },
  { name: 'single-quoted is not dynamic', cmd: "Write-Host '$X'", dynamic: [['Write-Host', false]] },
  { name: 'escaped is not dynamic', cmd: 'Write-Host `$X', dynamic: [['Write-Host', false]] },
  { name: 'plain is not dynamic', cmd: 'git push', dynamic: [['git', false]] },
];

describe('splitPowerShell', () => {
  it.each(rows)('$name: $cmd', ({ cmd, exact, contains, unclear, noProgram, dynamic }) => {
    const r = splitPowerShell(cmd);
    const argvs = r.commands.map((c) => c.argv);
    if (exact) expect(argvs).toEqual(exact);
    for (const want of contains ?? []) expect(argvs).toContainEqual(want);
    if (unclear) expect(r.unclear).toBe(unclear);
    for (const p of noProgram ?? []) expect(argvs.map((a) => a[0])).not.toContain(p);
    for (const [prog, want] of dynamic ?? []) expect(Boolean(r.commands.findLast((c) => c.argv[0] === prog)?.dynamicArgs)).toBe(want);
  });

  it('keeps opaque as the worst level', () => {
    expect(splitPowerShell("iex 'x'; pwsh -enc AAAA; cmd /c y").unclear).toBe('opaque');
  });

  it('does not recurse forever on deeply nested input', () => {
    const deep = '$('.repeat(200) + 'git push' + ')'.repeat(200);
    expect(splitPowerShell(deep).unclear).not.toBe('no');
  });
});
