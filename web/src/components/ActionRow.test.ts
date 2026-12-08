import { describe, expect, it } from 'vitest'
import { actionResultLabel } from './ActionRow.tsx'
import type { ActionItem } from './ActionRow.tsx'

const action = (over: Partial<ActionItem>): ActionItem => ({ kind: 'action', id: 'a', name: 'Bash', input: {}, children: [], ...over }) as ActionItem

describe('actionResultLabel', () => {
  it('reads "N passed" from Bash output', () => {
    expect(actionResultLabel(action({ result: { ok: true, content: 'Tests 12 passed (12)' } }))).toBe('12 passed')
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
