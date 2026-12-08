import { describe, expect, it } from 'vitest'
import { actionResultLabel } from './ActionRow.tsx'
import type { ActionItem } from './ActionRow.tsx'

const action = (over: Partial<ActionItem>): ActionItem => ({ kind: 'action', id: 'a', name: 'Bash', input: {}, children: [], ...over }) as ActionItem

describe('actionResultLabel', () => {
  it('reads "N passed" from Bash output', () => {
    expect(actionResultLabel(action({ result: { ok: true, content: 'Tests 12 passed (12)' } }))).toBe('12 passed')
  })
  it('prefers the Tests line of vitest output over the Test Files line', () => {
    const vitest = ' Test Files  2 passed (2)\n      Tests  12 passed (12)\n   Start at  10:00:00'
    expect(actionResultLabel(action({ result: { ok: true, content: vitest } }))).toBe('12 passed')
  })
  it('takes the last "N passed" when there is no Tests line', () => {
    expect(actionResultLabel(action({ result: { ok: true, content: 'suite a: 2 passed\nsuite b: 3 passed\n5 passed' } }))).toBe('5 passed')
  })
  it('counts Glob files, singular and plural', () => {
    expect(actionResultLabel(action({ name: 'Glob', result: { ok: true, content: 'a.ts' } }))).toBe('1 file')
    expect(actionResultLabel(action({ name: 'Glob', result: { ok: true, content: 'a.ts\nb.ts\nc.ts' } }))).toBe('3 files')
  })
  it('shows a task status', () => {
    expect(actionResultLabel(action({ name: 'Agent', task: { status: 'completed' } }))).toBe('completed')
  })
  it('shows failed for a failed result', () => {
    expect(actionResultLabel(action({ result: { ok: false, content: '3 passed' } }))).toBe('failed')
  })
  it('has no label otherwise', () => {
    expect(actionResultLabel(action({}))).toBeUndefined()
  })
})
