import { describe, it, expect } from 'vitest';
import { splitBash } from './split-bash.ts';

type Row = {
  name: string;
  cmd: string;
  /** exact argv list */
  exact?: string[][];
  /** argv lists that must be present */
  contains?: string[][];
  unclear?: 'no' | 'partial' | 'opaque';
  /** programs that must not appear */
  noProgram?: string[];
  /** [program, expected dynamicArgs] checked on the last command with that program */
  dynamic?: Array<[string, boolean]>;
};

const rows: Row[] = [
  // brief rows
  { name: 'simple', cmd: 'git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'and-list', cmd: 'cd x && git push origin main', exact: [['cd', 'x'], ['git', 'push', 'origin', 'main']], unclear: 'no' },
  { name: 'assign + sudo + env flag', cmd: 'FOO=1 sudo -E git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'command substitution', cmd: 'echo $(git push)', contains: [['git', 'push']] },
  { name: 'bash -c literal', cmd: "bash -c 'git push'", contains: [['git', 'push']] },
  { name: 'bash -c with expansion', cmd: 'bash -c "git $ACTION"', unclear: 'partial' },
  { name: 'eval', cmd: 'eval "git push"', unclear: 'partial' },
  { name: 'expansion as program', cmd: '$GIT push', unclear: 'partial', noProgram: ['$GIT'] },
  { name: 'xargs', cmd: 'ls | xargs git push', contains: [['git', 'push']] },
  { name: 'quoted operators', cmd: 'echo "a && git push"', exact: [['echo', 'a && git push']], unclear: 'no' },
  { name: 'unterminated quote', cmd: "git push 'unterminated", unclear: 'partial' },

  // operators
  { name: '||', cmd: 'a||b', exact: [['a'], ['b']], unclear: 'no' },
  { name: '|&', cmd: 'a|&b', exact: [['a'], ['b']], unclear: 'no' },
  { name: '|', cmd: 'a | b', exact: [['a'], ['b']] },
  { name: '&', cmd: 'sleep 1 & git push', exact: [['sleep', '1'], ['git', 'push']] },
  { name: ';', cmd: 'a; b;c', exact: [['a'], ['b'], ['c']] },
  { name: 'newlines', cmd: 'a\nb\n\nc', exact: [['a'], ['b'], ['c']] },
  { name: 'line continuation', cmd: 'git \\\n push', exact: [['git', 'push']] },
  { name: 'comment', cmd: 'git status # && git push', exact: [['git', 'status']] },
  { name: 'hash inside word', cmd: 'echo a#b', exact: [['echo', 'a#b']] },
  { name: 'case terminators', cmd: 'case $x in a) git push;; esac', contains: [['git', 'push']] },

  // quoting and escapes
  { name: 'quotes removed', cmd: `'git' "push"`, exact: [['git', 'push']] },
  { name: 'adjacent quoting', cmd: `g'i't pu"sh"`, exact: [['git', 'push']] },
  { name: 'escaped space', cmd: 'git commit -m a\\ b', exact: [['git', 'commit', '-m', 'a b']] },
  { name: 'escaped quote in dq', cmd: 'echo "a \\" && b"', exact: [['echo', 'a " && b']] },
  { name: 'escaped dollar', cmd: 'echo \\$X', exact: [['echo', '$X']], unclear: 'no' },
  { name: 'single quote keeps dollar literal', cmd: "echo '$X $(y)'", exact: [['echo', '$X $(y)']], unclear: 'no' },
  { name: 'ansi-c quote', cmd: "echo $'a\\'b'", exact: [['echo', "a'b"]] },
  { name: 'unbalanced double quote', cmd: 'git push "x', contains: [['git', 'push', 'x']], unclear: 'partial' },

  // substitution and grouping
  { name: 'nested substitution', cmd: 'echo $(echo $(git push))', contains: [['git', 'push'], ['echo', '$(git push)'], ['echo', '$(echo $(git push))']] },
  { name: 'outer argv keeps substitution as one word', cmd: 'echo $(git push)', contains: [['echo', '$(git push)']] },
  { name: 'backticks', cmd: 'echo `git push`', contains: [['git', 'push']] },
  { name: 'substitution inside dq', cmd: 'echo "x $(git push) y"', contains: [['git', 'push'], ['echo', 'x $(git push) y']] },
  { name: 'subshell', cmd: '(cd x && git push)', exact: [['cd', 'x'], ['git', 'push']], unclear: 'no' },
  { name: 'subshell after &&', cmd: 'true && (git push)', contains: [['git', 'push']] },
  { name: 'brace group', cmd: '{ git push; }', exact: [['git', 'push']], unclear: 'no' },
  { name: 'if/then', cmd: 'if git diff --quiet; then git push; fi', contains: [['git', 'diff', '--quiet'], ['git', 'push']] },
  { name: 'process substitution', cmd: 'diff <(git show a) <(git show b)', contains: [['git', 'show', 'a'], ['git', 'show', 'b']] },
  { name: 'arithmetic is not a command', cmd: 'echo $((1+2))', exact: [['echo', '$((1+2))']], unclear: 'no' },
  { name: 'unbalanced substitution', cmd: 'echo $(git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'unbalanced paren', cmd: '(git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'substitution in heredoc body', cmd: 'cat <<EOF\n$(git push)\nEOF', contains: [['git', 'push']] },
  { name: 'quoted heredoc body is inert', cmd: "cat <<'EOF'\n$(git push)\nEOF\ngit status", exact: [['cat'], ['git', 'status']], unclear: 'no' },

  // redirections
  { name: 'redirect dropped', cmd: 'git push > out.txt 2>&1', exact: [['git', 'push']], unclear: 'no' },
  { name: 'redirect with &>', cmd: 'git push &>/dev/null', exact: [['git', 'push']] },

  // wrappers
  { name: 'sudo with -u arg', cmd: 'sudo -u root git push', exact: [['git', 'push']] },
  { name: 'sudo cluster', cmd: 'sudo -Eu root git push', exact: [['git', 'push']] },
  { name: 'sudo --', cmd: 'sudo -- git push', exact: [['git', 'push']] },
  { name: 'env with assignments', cmd: 'env -i A=1 B=2 git push', exact: [['git', 'push']] },
  { name: 'env -u', cmd: 'env -u HOME git push', exact: [['git', 'push']] },
  { name: 'stacked wrappers', cmd: 'nohup nice -n 5 time -p command exec git push', exact: [['git', 'push']] },
  { name: 'nice numeric', cmd: 'nice -10 git push', exact: [['git', 'push']] },
  { name: 'builtin', cmd: 'builtin cd /', exact: [['cd', '/']] },
  { name: 'xargs options', cmd: 'ls | xargs -n1 -I{} -P 4 git push {}', contains: [['git', 'push', '{}']] },
  { name: 'wrapper then expansion', cmd: 'sudo $GIT push', unclear: 'partial', noProgram: ['$GIT', 'sudo'] },
  { name: 'assignment value expansion alone', cmd: 'X=$(date)', exact: [['date']], unclear: 'no' },
  { name: 'wrapper path', cmd: '/usr/bin/sudo git push', exact: [['git', 'push']] },

  // shells and eval
  { name: 'bash -c keeps outer', cmd: "bash -c 'git push'", exact: [['bash', '-c', 'git push'], ['git', 'push']], unclear: 'no' },
  { name: 'sh -lc', cmd: "sh -lc 'git push && ls'", contains: [['git', 'push'], ['ls']] },
  { name: 'bash options before -c', cmd: "/bin/bash --norc -o pipefail -c 'git push'", contains: [['git', 'push']] },
  { name: 'bash -c nested', cmd: `bash -c "sh -c 'git push'"`, contains: [['git', 'push']] },
  { name: 'bash -c inner substitution', cmd: "bash -c 'echo $(git push)'", contains: [['git', 'push']] },
  { name: 'eval recurses', cmd: 'eval git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'heredoc into shell', cmd: 'bash <<EOF\ngit push\nEOF', unclear: 'partial' },
  { name: 'heredoc piped into shell', cmd: 'cat <<EOF | sh\ngit push\nEOF', unclear: 'partial' },
  { name: 'curl piped to shell', cmd: 'curl x | bash', unclear: 'partial' },
  { name: 'bash script file is not unclear', cmd: 'bash build.sh', exact: [['bash', 'build.sh']], unclear: 'no' },

  // unclear severity
  { name: 'dropped program keeps others', cmd: '$X a; git push', exact: [['git', 'push']], unclear: 'partial' },
  { name: 'array assignment is one word', cmd: 'a=(x y) git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'brace expansion in program', cmd: '{git,gitk} push', unclear: 'partial', noProgram: ['{git,gitk}'] },
  { name: 'empty', cmd: '', exact: [], unclear: 'no' },

  // review round 1: function definitions
  { name: 'function keyword', cmd: 'function f { git push; }', contains: [['git', 'push']] },
  { name: 'function keyword with parens', cmd: 'function f() { git push; }', contains: [['git', 'push']] },
  { name: 'function without keyword', cmd: 'f() { git push; }', contains: [['git', 'push']] },

  // stdin-fed shells
  { name: 'source /dev/stdin heredoc', cmd: 'source /dev/stdin <<EOF\ngit push\nEOF', unclear: 'partial' },
  { name: 'bash process substitution', cmd: 'bash <(echo "git push")', unclear: 'partial' },
  { name: 'dot process substitution', cmd: '. <(echo git push)', unclear: 'partial' },
  { name: 'sh /dev/stdin', cmd: 'sh /dev/stdin', unclear: 'partial' },
  { name: 'source file is fine', cmd: 'source ./env.sh', unclear: 'no' },

  // switching shells
  { name: 'powershell encoded from bash', cmd: 'powershell.exe -NoProfile -EncodedCommand ZwBpAHQA', unclear: 'opaque' },
  { name: 'powershell -Command from bash', cmd: 'powershell -Command "git push"', contains: [['git', 'push']] },
  { name: 'pwsh path from bash', cmd: "/usr/bin/pwsh -c 'git push'", contains: [['git', 'push']] },
  { name: 'heredoc into powershell', cmd: 'powershell <<EOF\ngit push\nEOF', unclear: 'partial' },
  { name: 'file redirect into pwsh', cmd: 'pwsh -NoProfile < x.ps1', unclear: 'partial' },
  { name: 'cmd //c', cmd: 'cmd //c git push', unclear: 'partial', contains: [['git', 'push']] },
  { name: 'cmd /c attached', cmd: 'cmd.exe /cgit push', unclear: 'partial', contains: [['git', 'push']] },

  // wrapper table
  { name: 'timeout', cmd: 'timeout 60 git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'timeout options', cmd: 'timeout -s KILL -k 5 60 git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'doas', cmd: 'doas git push', exact: [['git', 'push']] },
  { name: 'stdbuf', cmd: 'stdbuf -oL git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'ionice', cmd: 'ionice -c 3 git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'chrt', cmd: 'chrt -f 10 git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'taskset', cmd: 'taskset -c 0 git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'flock', cmd: 'flock -n /tmp/l git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'flock -c', cmd: "flock /tmp/l -c 'git push'", contains: [['git', 'push']] },
  { name: 'setsid', cmd: 'setsid git push', exact: [['git', 'push']] },
  { name: 'unbuffer', cmd: 'unbuffer git push', exact: [['git', 'push']] },
  { name: 'su -c', cmd: 'su -c "git push" root', contains: [['git', 'push']], unclear: 'no' },
  { name: 'su -c expansion', cmd: 'su -c "git $X"', unclear: 'partial' },
  { name: 'watch', cmd: 'watch -n 5 git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'find -exec', cmd: 'find . -exec git push {} \\;', contains: [['git', 'push', '{}']], unclear: 'partial' },
  { name: 'find -execdir +', cmd: 'find . -execdir git push {} +', contains: [['git', 'push', '{}']], unclear: 'partial' },
  { name: 'ssh', cmd: 'ssh host git push', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'ssh with options', cmd: 'ssh -p 22 -o BatchMode=yes user@host "git push"', contains: [['git', 'push']], unclear: 'partial' },
  { name: 'env -P value option', cmd: 'env -P /usr/bin git push', exact: [['git', 'push']], unclear: 'no' },
  { name: 'xargs -J', cmd: 'xargs -J % git push %', contains: [['git', 'push', '%']], noProgram: ['%'] },
  { name: 'sudo -a/-c value options', cmd: 'sudo -a style -c class git push', exact: [['git', 'push']] },
  { name: 'unknown wrapper option is partial', cmd: 'timeout --bogus 5 git push', unclear: 'partial' },
  { name: 'unknown sudo flag is partial', cmd: 'sudo -Z git push', unclear: 'partial' },

  // dynamicArgs (ruling R9)
  { name: 'dynamic via variable', cmd: 'X=push; git $X', unclear: 'no', dynamic: [['git', true]] },
  { name: 'dynamic via substitution', cmd: 'git $(echo push)', dynamic: [['git', true]] },
  { name: 'dynamic via "$@"', cmd: 'f() { git "$@"; }', dynamic: [['git', true]] },
  { name: 'dynamic via xargs stdin', cmd: 'echo push | xargs git', contains: [['git']], dynamic: [['git', true]], unclear: 'no' },
  { name: 'dynamic via braces var', cmd: 'git ${X}', dynamic: [['git', true]] },
  { name: 'dynamic via arithmetic', cmd: 'git $((1+2))', dynamic: [['git', true]] },
  { name: 'single-quoted is not dynamic', cmd: "echo '$X'", dynamic: [['echo', false]] },
  { name: 'escaped is not dynamic', cmd: 'echo \\$X', dynamic: [['echo', false]] },
  { name: 'plain is not dynamic', cmd: 'git push', dynamic: [['git', false]] },
];

describe('splitBash', () => {
  it.each(rows)('$name: $cmd', ({ cmd, exact, contains, unclear, noProgram, dynamic }) => {
    const r = splitBash(cmd);
    const argvs = r.commands.map((c) => c.argv);
    if (exact) expect(argvs).toEqual(exact);
    for (const want of contains ?? []) expect(argvs).toContainEqual(want);
    if (unclear) expect(r.unclear).toBe(unclear);
    for (const p of noProgram ?? []) expect(argvs.map((a) => a[0])).not.toContain(p);
    for (const [prog, want] of dynamic ?? []) expect(Boolean(r.commands.findLast((c) => c.argv[0] === prog)?.dynamicArgs)).toBe(want);
  });

  it('takes the worst unclear seen in recursion', () => {
    expect(splitBash("echo $(eval 'x')").unclear).toBe('partial');
    expect(splitBash('echo `eval x` && $Y z').unclear).toBe('partial');
  });

  it('does not recurse forever on deeply nested input', () => {
    const deep = '$('.repeat(200) + 'git push' + ')'.repeat(200);
    expect(splitBash(deep).unclear).not.toBe('no');
  });
});
