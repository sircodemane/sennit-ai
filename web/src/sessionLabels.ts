import type { ModelInfo } from '../../shared/types.ts'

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
