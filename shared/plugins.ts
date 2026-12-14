import type { GateAction } from './types.ts'

export type Ability = 'files.read' | 'files.write' | 'data' | 'commands' | 'session'

export const ABILITIES: readonly Ability[] = ['files.read', 'files.write', 'data', 'commands', 'session']

export const ABILITY_DEFAULTS: Record<Ability, GateAction> = {
  'files.read': 'allow',
  'files.write': 'ask',
  data: 'allow',
  commands: 'ask',
  session: 'allow',
}

export type PluginManifest = {
  name: string
  description: string
  abilities: Ability[]
  commands: Record<string, string[]>
}

export const PLUGIN_LIMITS = { versionBytes: 20 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, files: 500 }

export type PluginSummary = {
  id: string
  name: string
  description: string
  currentVersion: number | null
  abilities: Ability[]
  commands: { name: string; argv: string[]; approved: boolean }[]
  gates: Partial<Record<Ability, GateAction>>
  abilitiesChanged: boolean
  work: { holderSessionId: string; baseVersion: number | null } | null
  updatedAt: string
}

export type PluginVersionInfo = { number: number; note: string; savedAt: string; abilities: Ability[] }

export type PluginFile = { path: string; base64: string }

export type PluginCall =
  | { op: 'files.read'; path: string }
  | { op: 'files.list'; path: string }
  | { op: 'data.get'; key: string }
  | { op: 'data.set'; key: string; value: unknown }
  | { op: 'files.write'; path: string; content: string | { base64: string } }
  | { op: 'files.remove'; path: string }
  | { op: 'run'; command: string }

export type CommandResult = { exitCode: number | null; stdout: string; stderr: string; truncated: boolean }

export type PluginAsk = {
  id: string
  pluginId: string
  pluginName: string
  ability: Ability
  what: string
  /** A second line under `what`: why this ask came (the files a command's plugin changed, or that a hook runs on commit). */
  detail: string | null
  /** Whether Always allow is offered; never for a hook write. */
  allowAlways: boolean
  createdAt: string
}

const KNOWN_KEYS = ['name', 'description', 'abilities', 'commands']
const NAME_MAX = 60
const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const COMMANDS_MAX = 50
const ARGV_MAX = 100

// Characters that do not show as themselves: controls, format characters (bidi overrides, zero-width) and line breaks.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const QUOTED_ESCAPES = /["\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** `text` in double quotes, with `"` as `\"` and each unseen character as its code (`\u{202E}`); backslashes kept as they are. */
function quoted(text: string): string {
  const escaped = text.replace(QUOTED_ESCAPES, (c) =>
    c === '"' ? '\\"' : `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`,
  )
  return `"${escaped}"`
}

/**
 * A command's program and arguments as one line, as the person approves it: a part that is empty or has a space, a
 * quote or an unseen character is shown quoted, so what is shown is what runs.
 */
export function formatArgv(argv: string[]): string {
  return argv.map((part) => (part === '' || /[\s"']/.test(part) || UNSEEN.test(part) ? quoted(part) : part)).join(' ')
}

/** Files that run when the person commits, besides the hook folders. */
export const HOOK_CONFIG_FILES: readonly string[] = [
  '.pre-commit-config.yaml',
  'lefthook.yml',
  '.lefthook.yml',
  'lefthook-local.yml',
]
export const HOOK_FOLDERS: readonly string[] = ['.husky', '.githooks']

/** Build and config files, matched on a path's last segment (case-folded on Windows). `*` stands for any text. */
export const SENSITIVE_NAMES: readonly string[] = [
  'Makefile',
  'makefile',
  'GNUmakefile',
  '*.mk',
  'package.json',
  '.npmrc',
  '*.gradle',
  '*.gradle.kts',
  'gradlew',
  'gradlew.bat',
  'pom.xml',
  'mvnw',
  'mvnw.cmd',
  'Cargo.toml',
  'build.rs',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'tox.ini',
  'noxfile.py',
  'conftest.py',
  'CMakeLists.txt',
  '*.cmake',
  'meson.build',
  'Justfile',
  'justfile',
  'Taskfile.yml',
  'Rakefile',
  'Gemfile',
  'go.mod',
  '*.csproj',
  '*.sln',
  'Directory.Build.*',
  '.gitattributes',
]

/** Patterns that need the folder as well: matched on the path's last segments. */
export const SENSITIVE_PATHS: readonly string[] = ['gradle/wrapper/*', '.cargo/config*']

/** Script and binary extensions. General source extensions (.js, .ts, .py, .rb) are deliberately not here. */
export const SENSITIVE_EXTENSIONS: readonly string[] = [
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.psm1',
  '.bat',
  '.cmd',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
]

/** Folders whose every file counts as a script. */
export const SENSITIVE_FOLDERS: readonly string[] = ['bin', 'scripts']

/** Programs that run the project's own code whatever they are given. */
export const CODE_PROGRAMS: readonly string[] = [
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'tsx',
  'ts-node',
  'vitest',
  'jest',
  'mocha',
  'pytest',
  'tox',
  'nox',
  'make',
  'gradle',
  'gradlew',
  'mvn',
  'mvnw',
  'rake',
  'bundle',
  'just',
  'task',
  'phpunit',
  'rspec',
]

/** Programs that run project code only for certain first arguments. */
export const CODE_PROGRAMS_WITH_ARG: Readonly<Record<string, readonly string[]>> = {
  cargo: ['test', 'run', 'bench', 'build'],
  go: ['test', 'run', 'generate', 'build'],
  dotnet: ['test', 'run', 'build'],
  python: ['-m'],
  python3: ['-m'],
  py: ['-m'],
  node: ['--test'],
}

/** A path as it is compared: `/` separated, no leading `./` or trailing `/`, lower-cased when `fold` (Windows). */
export function normalizePluginPath(p: string, fold: boolean): string {
  let out = p.replace(/\\/g, '/')
  while (out.startsWith('./')) out = out.slice(2)
  out = out.replace(/\/+$/, '')
  return fold ? out.toLowerCase() : out
}

/** Whether `text` matches `pattern`, where `*` is any run of characters. */
function globMatches(pattern: string, text: string): boolean {
  const re = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${re}$`).test(text)
}

/** Whether a project-relative path is a build file, a config file or a script: a change to it can change what runs. */
export function isSensitivePath(rel: string, fold: boolean): boolean {
  const segments = normalizePluginPath(rel, fold).split('/')
  const last = segments[segments.length - 1] ?? ''
  const cased = (s: string): string => (fold ? s.toLowerCase() : s)
  if (SENSITIVE_NAMES.some((n) => globMatches(cased(n), last))) return true
  if (SENSITIVE_EXTENSIONS.some((e) => last.endsWith(e))) return true
  if (segments.slice(0, -1).some((s) => SENSITIVE_FOLDERS.includes(s))) return true
  return SENSITIVE_PATHS.some((p) => {
    const size = p.split('/').length
    return segments.length >= size && globMatches(cased(p), segments.slice(-size).join('/'))
  })
}

/** Whether a command runs the project's own code without naming it (npm test, cargo test, pytest, ...). */
export function runsProjectCode(argv: string[]): boolean {
  const first = argv[0]
  if (first === undefined) return false
  const base = (first.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
  if (CODE_PROGRAMS.includes(base)) return true
  const args = CODE_PROGRAMS_WITH_ARG[base]
  return args !== undefined && argv[1] !== undefined && args.includes(argv[1])
}

/** Whether any word of a command, read as a path, is `rel`. */
export function namesPath(argv: string[], rel: string, fold: boolean): boolean {
  const want = normalizePluginPath(rel, fold)
  return argv.some((part) => normalizePluginPath(part, fold) === want)
}

/** The re-ask's detail line: what the plugin changed, at most 10 paths. */
export function changedLine(paths: string[]): string {
  const shown = paths.slice(0, 10).map(shownPath).join(', ')
  const more = paths.length > 10 ? `, and ${paths.length - 10} more` : ''
  return `It changed these since you last allowed it: ${shown}${more}`
}

/** A path in an ask's copy: quoted, with unseen characters as their codes, only when it has one. */
function shownPath(p: string): string {
  return UNSEEN.test(p) ? quoted(p) : p
}

export function parseManifest(
  raw: string,
): { ok: true; manifest: PluginManifest } | { ok: false; problems: string[] } {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { ok: false, problems: ['sennit-plugin.json is not valid JSON'] }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, problems: ['sennit-plugin.json must be a JSON object'] }
  }
  const obj = data as Record<string, unknown>
  const problems: string[] = []

  let name = ''
  if (typeof obj.name !== 'string') problems.push('name is required and must be text')
  else if (obj.name.trim() === '') problems.push('name must not be empty')
  else if (obj.name.length > NAME_MAX) problems.push(`name must be at most ${NAME_MAX} characters`)
  else name = obj.name

  let description = ''
  if (obj.description !== undefined) {
    if (typeof obj.description === 'string') description = obj.description
    else problems.push('description must be text')
  }

  const abilities: Ability[] = []
  if (obj.abilities !== undefined) {
    if (!Array.isArray(obj.abilities)) problems.push('abilities must be a list')
    else {
      for (const a of obj.abilities) {
        if (typeof a !== 'string' || !ABILITIES.includes(a as Ability)) {
          problems.push(`unknown ability "${String(a)}"`)
        } else if (abilities.includes(a as Ability)) {
          problems.push(`duplicate ability "${a}"`)
        } else abilities.push(a as Ability)
      }
    }
  }

  const commands: Record<string, string[]> = {}
  if (obj.commands !== undefined) {
    const c = obj.commands
    if (typeof c !== 'object' || c === null || Array.isArray(c)) problems.push('commands must be an object')
    else {
      const entries = Object.entries(c)
      if (entries.length > COMMANDS_MAX) problems.push(`at most ${COMMANDS_MAX} commands`)
      for (const [cname, argv] of entries) {
        if (!COMMAND_NAME.test(cname)) {
          problems.push(`command name "${cname}" must be 1 to 40 letters, digits, - or _, starting with a letter or digit`)
        } else if (
          !Array.isArray(argv) ||
          argv.length < 1 ||
          argv.length > ARGV_MAX ||
          !argv.every((a) => typeof a === 'string' && a !== '')
        ) {
          problems.push(`command "${cname}" must be a list of 1 to ${ARGV_MAX} non-empty text parts`)
        } else commands[cname] = argv as string[]
      }
      if (entries.length > 0 && !abilities.includes('commands')) {
        problems.push('commands are listed but the commands ability is not declared')
      }
    }
  }

  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.includes(key)) problems.push(`unknown key "${key}"`)
  }

  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, manifest: { name, description, abilities, commands } }
}

export function abilityForCall(call: PluginCall): Ability {
  switch (call.op) {
    case 'files.read':
    case 'files.list':
      return 'files.read'
    case 'files.write':
    case 'files.remove':
      return 'files.write'
    case 'run':
      return 'commands'
    case 'data.get':
    case 'data.set':
      return 'data'
  }
}

export function describeCall(call: PluginCall): string {
  switch (call.op) {
    case 'files.read':
      return `read ${shownPath(call.path)}`
    case 'files.list':
      return `list ${shownPath(call.path)}`
    case 'data.get':
      return `read saved data "${call.key}"`
    case 'data.set':
      return `save data "${call.key}"`
    case 'files.write':
      return `write ${shownPath(call.path)}`
    case 'files.remove':
      return `delete ${shownPath(call.path)}`
    case 'run':
      return `run ${call.command}`
  }
}
