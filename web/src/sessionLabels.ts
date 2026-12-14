import { PERMISSION_MODE_INFO } from '../../shared/types.ts'
import type { ModelInfo, PermissionMode } from '../../shared/types.ts'
import type { SettingsItem } from './timeline.ts'

/** The models offered when Claude's list isn't cached yet: its aliases. */
export const FALLBACK_MODELS: ModelInfo[] = ['default', 'opus', 'sonnet', 'haiku'].map((value) => ({ value, displayName: value }))

/** "high effort", or "default effort" for a session started with the model's default. */
export function effortLabel(effort?: string): string {
  return `${effort || 'default'} effort`
}

// A model name at the start of a description: a capitalised word and a version, as in "Opus 5.5 · …".
const MODEL_NAME = /^([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)* \d+(?:\.\d+)*)(?:\s|·|$)/

/** The model's display name from the cached list; `default` shows the model its description names. */
export function modelLabel(model: string, models: ModelInfo[] | null): string {
  const info = models?.find((m) => m.value === model)
  if (!info) return model
  if (model === 'default') return info.description?.match(MODEL_NAME)?.[1] ?? info.displayName
  return info.displayName
}

/** The conversation line for a settings change: what changed, and to what. */
export function settingsChangeText(item: SettingsItem, models: ModelInfo[] | null): string {
  switch (item.setting) {
    case 'model': {
      const text = `Model changed to ${modelLabel(item.value ?? 'default', models)}`
      return item.effortReset ? `${text}; effort reset to the model's default` : text
    }
    case 'effort':
      return `Effort changed to ${item.value ?? "the model's default"}`
    case 'permissionMode': {
      const mode = item.value as PermissionMode
      const label = PERMISSION_MODE_INFO[mode]?.label ?? item.value
      return item.by === 'claude' ? `Claude switched to ${label}` : `Permission mode changed to ${label}`
    }
  }
}
