import { expect, test } from 'vitest'
import { PERMISSION_MODES } from './types.ts'

test('permission modes never offer bypassPermissions', () => {
  expect(PERMISSION_MODES).not.toContain('bypassPermissions')
})
