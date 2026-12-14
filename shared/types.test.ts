import { expect, test } from 'vitest'
import { PERMISSION_MODE_INFO, PERMISSION_MODES } from './types.ts'

test('permission modes never offer bypassPermissions', () => {
  expect(PERMISSION_MODES).not.toContain('bypassPermissions')
})

test('every permission mode has a plain label and a one-line description', () => {
  for (const mode of PERMISSION_MODES) {
    const info = PERMISSION_MODE_INFO[mode]
    expect(info.label.trim(), mode).not.toBe('')
    expect(info.description.trim(), mode).not.toBe('')
    expect(info.description, mode).not.toContain('\n')
  }
})
