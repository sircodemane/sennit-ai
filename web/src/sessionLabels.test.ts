import { describe, expect, it } from 'vitest'
import type { ModelInfo } from '../../shared/types.ts'
import { effortLabel, modelLabel, settingsChangeText } from './sessionLabels.ts'
import type { SettingsItem } from './timeline.ts'

const models: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Most capable for complex work' },
  { value: 'opus', displayName: 'Opus 5.5', description: 'Most capable' },
  { value: 'haiku', displayName: 'Haiku 4.5' },
  { value: 'odd', displayName: 'Default (odd)', description: 'Uses whatever is best right now' },
]

describe('effortLabel', () => {
  it('names the level or says default', () => {
    expect(effortLabel('high')).toBe('high effort')
    expect(effortLabel()).toBe('default effort')
    expect(effortLabel('')).toBe('default effort')
  })
})

describe('modelLabel', () => {
  it('uses the display name', () => {
    expect(modelLabel('opus', models)).toBe('Opus 5.5')
  })
  it('falls back to the raw value without the list or the model', () => {
    expect(modelLabel('opus', null)).toBe('opus')
    expect(modelLabel('opus', [])).toBe('opus')
    expect(modelLabel('mystery', models)).toBe('mystery')
  })
  it('for default, names the model at the start of its description', () => {
    expect(modelLabel('default', models)).toBe('Opus 5.5')
  })
  it('for default, keeps the display name when the description does not read like a model name', () => {
    expect(modelLabel('odd', models)).toBe('Default (odd)')
    expect(modelLabel('default', [{ value: 'default', displayName: 'Default (recommended)' }])).toBe('Default (recommended)')
  })
})

describe('settingsChangeText', () => {
  const cache: ModelInfo[] = [{ value: 'sonnet', displayName: 'Sonnet 5.5' }]
  const item = (rest: Partial<SettingsItem> & Pick<SettingsItem, 'setting' | 'value'>): SettingsItem => ({ kind: 'settings', by: 'you', ...rest })

  it('says a model change, with and without an effort reset', () => {
    expect(settingsChangeText(item({ setting: 'model', value: 'sonnet' }), cache)).toBe('Model changed to Sonnet 5.5')
    expect(settingsChangeText(item({ setting: 'model', value: 'sonnet', effortReset: true }), cache)).toBe(
      "Model changed to Sonnet 5.5; effort reset to the model's default",
    )
  })
  it('says an effort change, or the default', () => {
    expect(settingsChangeText(item({ setting: 'effort', value: 'high' }), cache)).toBe('Effort changed to high')
    expect(settingsChangeText(item({ setting: 'effort', value: null }), cache)).toBe("Effort changed to the model's default")
  })
  it('says a mode change by you or by Claude', () => {
    expect(settingsChangeText(item({ setting: 'permissionMode', value: 'acceptEdits' }), cache)).toBe('Permission mode changed to Accept edits')
    expect(settingsChangeText(item({ setting: 'permissionMode', value: 'acceptEdits', by: 'claude' }), cache)).toBe('Claude switched to Accept edits')
  })
})
