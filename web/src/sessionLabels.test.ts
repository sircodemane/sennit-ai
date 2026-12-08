import { describe, expect, it } from 'vitest'
import type { ModelInfo } from '../../shared/types.ts'
import { effortLabel, modelLabel } from './sessionLabels.ts'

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
