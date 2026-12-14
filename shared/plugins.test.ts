import { describe, expect, it } from 'vitest'
import {
  ABILITY_DEFAULTS,
  abilityForCall,
  changedLine,
  describeCall,
  formatArgv,
  HOOK_CONFIG_FILES,
  HOOK_FOLDERS,
  isSensitivePath,
  namesPath,
  normalizePluginPath,
  parseManifest,
  runsProjectCode,
} from './plugins.ts'

describe('parseManifest', () => {
  it('reads a valid manifest', () => {
    const r = parseManifest('{"name":"Diff viewer","description":"Shows diffs","abilities":["files.read","data"]}')
    expect(r).toEqual({
      ok: true,
      manifest: { name: 'Diff viewer', description: 'Shows diffs', abilities: ['files.read', 'data'], commands: {} },
    })
  })

  it('defaults description to empty and abilities to none', () => {
    const r = parseManifest('{"name":"A"}')
    expect(r).toEqual({ ok: true, manifest: { name: 'A', description: '', abilities: [], commands: {} } })
  })

  it('rejects text that is not JSON', () => {
    const r = parseManifest('nope')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toContain('sennit-plugin.json is not valid JSON')
  })

  it('reports a missing name', () => {
    const r = parseManifest('{"abilities":[]}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toHaveLength(1)
  })

  it('reports an empty name and a name over 60 characters', () => {
    for (const name of ['', 'x'.repeat(61)]) {
      const r = parseManifest(JSON.stringify({ name }))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.problems).toHaveLength(1)
    }
  })

  it('reports an unknown ability, a duplicate and an unknown key together', () => {
    const r = parseManifest('{"name":"A","abilities":["network","data","data"],"x":1}')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.problems).toHaveLength(3)
      expect(r.problems.join('\n')).toContain('unknown key "x"')
    }
  })

  it('reports every problem at once', () => {
    const r = parseManifest('{"abilities":["network","data","data"]}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toHaveLength(3)
  })
})

describe('manifest commands', () => {
  const withCommands = (commands: unknown, abilities: string[] = ['commands']) =>
    parseManifest(JSON.stringify({ name: 'A', abilities, commands }))

  it('reads declared commands', () => {
    const r = withCommands({ diff: ['git', 'diff', '--no-color', 'main'] })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.manifest.commands.diff).toEqual(['git', 'diff', '--no-color', 'main'])
  })

  it('reports one problem for each bad command, all together', () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['c' + i, ['x']]))
    const cases: unknown[] = [
      { '-x': ['git'] },
      { ['a'.repeat(41)]: ['git'] },
      { a: [] },
      { a: ['git', ''] },
      { a: ['git', 1] },
      many,
      [],
    ]
    for (const commands of cases) {
      const r = withCommands(commands)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.problems).toHaveLength(1)
    }
    const r = withCommands({ '-x': ['git'], a: [], b: ['git', ''] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toHaveLength(3)
  })

  it('accepts 50 commands and a 100-part list', () => {
    const fifty = Object.fromEntries(Array.from({ length: 50 }, (_, i) => ['c' + i, ['x']]))
    expect(withCommands(fifty).ok).toBe(true)
    expect(withCommands({ a: Array.from({ length: 100 }, () => 'x') }).ok).toBe(true)
    expect(withCommands({ a: Array.from({ length: 101 }, () => 'x') }).ok).toBe(false)
  })

  it('needs the commands ability when commands are declared', () => {
    const r = withCommands({ a: ['git'] }, [])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toEqual(['commands are listed but the commands ability is not declared'])
  })

  it('quotes an argument with a space or quote, escaping only the quote', () => {
    expect(formatArgv(['git', 'commit', '-m', 'a b'])).toBe('git commit -m "a b"')
    expect(formatArgv(['echo', 'say "hi"'])).toBe('echo "say \\"hi\\""')
    expect(formatArgv(['echo', "it's"])).toBe('echo "it\'s"')
    expect(formatArgv(['echo', ''])).toBe('echo ""')
  })

  it('keeps the single backslashes of a Windows path', () => {
    expect(formatArgv(['C:\\Program Files\\nodejs\\node.exe', 'x.js'])).toBe('"C:\\Program Files\\nodejs\\node.exe" x.js')
    expect(formatArgv(['C:\\tools\\run.exe'])).toBe('C:\\tools\\run.exe')
  })

  it('quotes an argument with an invisible or control character and shows the character as its code', () => {
    expect(formatArgv(['rm', 'safe\u202Etxt.exe'])).toBe('rm "safe\\u{202E}txt.exe"')
    expect(formatArgv(['echo', 'a\u200Bb'])).toBe('echo "a\\u{200B}b"')
    expect(formatArgv(['echo', 'a\u2066b\u2069'])).toBe('echo "a\\u{2066}b\\u{2069}"')
    expect(formatArgv(['echo', 'line\nbreak\u2028'])).toBe('echo "line\\u{A}break\\u{2028}"')
  })
})

describe('abilities', () => {
  it('has the agreed defaults', () => {
    expect(ABILITY_DEFAULTS).toEqual({
      'files.read': 'allow',
      'files.write': 'ask',
      data: 'allow',
      commands: 'ask',
      session: 'allow',
    })
  })

  it('maps calls to abilities and descriptions', () => {
    expect(describeCall({ op: 'files.read', path: 'src/app.ts' })).toBe('read src/app.ts')
    expect(describeCall({ op: 'files.list', path: 'src' })).toBe('list src')
    expect(abilityForCall({ op: 'files.list', path: 'src' })).toBe('files.read')
    expect(abilityForCall({ op: 'data.set', key: 'k', value: 1 })).toBe('data')
    expect(abilityForCall({ op: 'run', command: 'diff' })).toBe('commands')
    expect(abilityForCall({ op: 'files.write', path: 'a', content: 'x' })).toBe('files.write')
    expect(abilityForCall({ op: 'files.remove', path: 'a' })).toBe('files.write')
    expect(describeCall({ op: 'files.remove', path: 'a.txt' })).toBe('delete a.txt')
    expect(describeCall({ op: 'files.write', path: 'a.txt', content: 'x' })).toBe('write a.txt')
    expect(describeCall({ op: 'run', command: 'diff' })).toBe('run diff')
  })

  it('shows a path with an invisible or control character quoted, the character as its code', () => {
    expect(describeCall({ op: 'files.write', path: 'src/a​b.ts', content: 'x' })).toBe('write "src/a\\u{200B}b.ts"')
    expect(describeCall({ op: 'files.remove', path: 'x‮gpj.exe' })).toBe('delete "x\\u{202E}gpj.exe"')
    expect(describeCall({ op: 'files.write', path: 'my "notes".txt', content: 'x' })).toBe('write my "notes".txt')
    expect(describeCall({ op: 'files.write', path: 'src\\a b.ts', content: 'x' })).toBe('write src\\a b.ts')
  })
})

describe('normalizePluginPath', () => {
  it('uses forward slashes, drops leading ./ and trailing /, and folds case on request', () => {
    expect(normalizePluginPath('.\\sub\\Tool.js', false)).toBe('sub/Tool.js')
    expect(normalizePluginPath('././a/b/', false)).toBe('a/b')
    expect(normalizePluginPath('Sub/Tool.JS', true)).toBe('sub/tool.js')
  })
})

describe('isSensitivePath', () => {
  it('flags build files, config files and scripts', () => {
    for (const p of [
      'Makefile',
      'sub/package.json',
      'gradle/wrapper/gradle-wrapper.properties',
      '.cargo/config.toml',
      'tools/run.sh',
      'bin/deploy',
      'scripts/x.js',
      'app.csproj',
      'x/Directory.Build.props',
      'rules.mk',
      'build.gradle.kts',
      'a/bin/sub/tool',
    ]) {
      expect(isSensitivePath(p, false), p).toBe(true)
    }
  })

  it('leaves ordinary source and data alone', () => {
    for (const p of ['src/app.ts', 'README.md', 'data.json', 'tool.js', 'binary/x.txt', 'scripts']) {
      expect(isSensitivePath(p, false), p).toBe(false)
    }
  })

  it('matches spellings of the same path alike', () => {
    expect(isSensitivePath('./Makefile', false)).toBe(true)
    expect(isSensitivePath('sub\\package.json', false)).toBe(true)
    expect(isSensitivePath('tools\\run.sh', false)).toBe(true)
  })

  it('folds case only when asked', () => {
    expect(isSensitivePath('MAKEFILE', true)).toBe(true)
    expect(isSensitivePath('MAKEFILE', false)).toBe(false)
    expect(isSensitivePath('Run.SH', true)).toBe(true)
  })
})

describe('runsProjectCode', () => {
  it('is true for programs that run project code', () => {
    for (const argv of [
      ['npm', 'test'],
      ['C:\\x\\npx.cmd', 'vitest'],
      ['cargo', 'test'],
      ['go', 'generate'],
      ['python3', '-m', 'pytest'],
      ['node', '--test'],
      ['make'],
      ['/usr/bin/MAKE'],
      ['gradlew.bat', 'build'],
    ]) {
      expect(runsProjectCode(argv), argv.join(' ')).toBe(true)
    }
  })

  it('is false for the rest', () => {
    for (const argv of [['git', 'diff', 'main'], ['cargo', 'fmt'], ['node', 'tool.js'], ['python', 'tool.py'], ['cargo'], []]) {
      expect(runsProjectCode(argv), argv.join(' ')).toBe(false)
    }
  })
})

describe('namesPath', () => {
  it('finds a path among the words however it is spelled', () => {
    expect(namesPath(['node', './tool.js'], 'tool.js', false)).toBe(true)
    expect(namesPath(['node', '.\\sub\\tool.js'], 'sub/tool.js', false)).toBe(true)
    expect(namesPath(['./gradlew', 'build'], 'gradlew', false)).toBe(true)
    expect(namesPath(['node', 'tool.js'], 'other.js', false)).toBe(false)
  })

  it('folds case only when asked', () => {
    expect(namesPath(['node', 'TOOL.js'], 'tool.js', true)).toBe(true)
    expect(namesPath(['node', 'TOOL.js'], 'tool.js', false)).toBe(false)
  })
})

describe('changedLine', () => {
  it('lists the paths', () => {
    expect(changedLine(['a', 'b'])).toBe('It changed these since you last allowed it: a, b')
  })

  it('caps at 10 and counts the rest', () => {
    const paths = Array.from({ length: 12 }, (_, i) => `f${i}`)
    expect(changedLine(paths)).toBe(
      `It changed these since you last allowed it: ${paths.slice(0, 10).join(', ')}, and 2 more`,
    )
  })
})

describe('hook lists', () => {
  it('are the design lists', () => {
    expect(HOOK_CONFIG_FILES).toEqual(['.pre-commit-config.yaml', 'lefthook.yml', '.lefthook.yml', 'lefthook-local.yml'])
    expect(HOOK_FOLDERS).toEqual(['.husky', '.githooks'])
  })
})

describe('every sensitive-list entry', () => {
  // Written out from the design spec, not taken from the code's own lists: a typo in either fails here.
  const names = [
    'Makefile', 'makefile', 'GNUmakefile', 'rules.mk', 'package.json', '.npmrc', 'build.gradle', 'build.gradle.kts',
    'gradlew', 'gradlew.bat', 'pom.xml', 'mvnw', 'mvnw.cmd', 'Cargo.toml', 'build.rs', 'pyproject.toml', 'setup.py',
    'setup.cfg', 'tox.ini', 'noxfile.py', 'conftest.py', 'CMakeLists.txt', 'x.cmake', 'meson.build', 'Justfile',
    'justfile', 'Taskfile.yml', 'Rakefile', 'Gemfile', 'go.mod', 'app.csproj', 'app.sln', 'Directory.Build.props',
    'Directory.Build.targets', '.gitattributes',
  ]
  for (const n of names) {
    it(`${n} is sensitive, at the root and in a folder`, () => {
      expect(isSensitivePath(n, false)).toBe(true)
      expect(isSensitivePath(`sub/dir/${n}`, false)).toBe(true)
    })
  }

  const pathEntries = [
    'gradle/wrapper/gradle-wrapper.properties',
    'gradle/wrapper/gradle-wrapper.jar',
    '.cargo/config',
    '.cargo/config.toml',
    'sub/gradle/wrapper/x',
    'sub/.cargo/config.toml',
  ]
  for (const n of pathEntries) {
    it(`${n} is sensitive`, () => expect(isSensitivePath(n, false)).toBe(true))
  }

  const extensions = ['.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd', '.exe', '.dll', '.so', '.dylib']
  for (const e of extensions) {
    it(`a ${e} file is sensitive`, () => {
      expect(isSensitivePath(`tools/run${e}`, false)).toBe(true)
      expect(isSensitivePath(`run${e}x`, false)).toBe(false)
    })
  }

  for (const f of ['bin', 'scripts']) {
    it(`any file under ${f}/ is sensitive`, () => {
      expect(isSensitivePath(`${f}/tool`, false)).toBe(true)
      expect(isSensitivePath(`a/${f}/b/c.txt`, false)).toBe(true)
      expect(isSensitivePath(`${f}x/a.txt`, false)).toBe(false)
      expect(isSensitivePath(`x${f}/a.txt`, false)).toBe(false)
    })
  }

  it('near misses are not sensitive', () => {
    for (const p of [
      'notMakefile', 'Makefile.bak', 'scriptsx/a.txt', 'view.js', 'xpackage.json', 'package.json.bak', 'pom.xml.orig',
      'gradle/wrapper', 'gradle/other/x', 'cargo/config.toml', '.cargo/other', 'x.mkx', 'build.rs.txt', 'go.sum',
      'run.shx', 'sh', 'Directory.Buildx', 'app.csproj.user', 'src/index.ts', 'tool.py', 'a.rb', 'a.mjs',
    ]) {
      expect(isSensitivePath(p, false), p).toBe(false)
    }
  })
})

describe('every code-program entry', () => {
  const programs = [
    'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'tsx', 'ts-node', 'vitest', 'jest', 'mocha', 'pytest', 'tox', 'nox',
    'make', 'gradle', 'gradlew', 'mvn', 'mvnw', 'rake', 'bundle', 'just', 'task', 'phpunit', 'rspec',
  ]
  for (const p of programs) {
    it(`${p} runs project code with any arguments`, () => {
      expect(runsProjectCode([p, 'anything'])).toBe(true)
      expect(runsProjectCode([p])).toBe(true)
      expect(runsProjectCode([`${p}x`, 'a'])).toBe(false)
    })
  }

  const withArg: [string, string[]][] = [
    ['cargo', ['test', 'run', 'bench', 'build']],
    ['go', ['test', 'run', 'generate', 'build']],
    ['dotnet', ['test', 'run', 'build']],
    ['python', ['-m']],
    ['python3', ['-m']],
    ['py', ['-m']],
    ['node', ['--test']],
  ]
  for (const [program, args] of withArg) {
    for (const a of args) {
      it(`${program} ${a} runs project code`, () => expect(runsProjectCode([program, a])).toBe(true))
    }
    it(`${program} with another or no first argument does not`, () => {
      expect(runsProjectCode([program, 'zzz'])).toBe(false)
      expect(runsProjectCode([program])).toBe(false)
    })
  }
})
