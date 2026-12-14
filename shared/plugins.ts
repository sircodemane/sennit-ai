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

export type PluginManifest = { name: string; description: string; abilities: Ability[] }

export const PLUGIN_LIMITS = { versionBytes: 20 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, files: 500 }

export type PluginSummary = {
  id: string
  name: string
  description: string
  currentVersion: number | null
  abilities: Ability[]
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

export type PluginAsk = {
  id: string
  pluginId: string
  pluginName: string
  ability: Ability
  what: string
  createdAt: string
}

const KNOWN_KEYS = ['name', 'description', 'abilities']
const NAME_MAX = 60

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

  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.includes(key)) problems.push(`unknown key "${key}"`)
  }

  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, manifest: { name, description, abilities } }
}

export function abilityForCall(call: PluginCall): Ability {
  return call.op === 'files.read' || call.op === 'files.list' ? 'files.read' : 'data'
}

export function describeCall(call: PluginCall): string {
  switch (call.op) {
    case 'files.read':
      return `read ${call.path}`
    case 'files.list':
      return `list ${call.path}`
    case 'data.get':
      return `read saved data "${call.key}"`
    case 'data.set':
      return `save data "${call.key}"`
  }
}
