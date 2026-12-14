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
