// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionItem } from '../timeline.ts'
import { ActionRow } from './ActionRow.tsx'

afterEach(cleanup)

const call = (over: Partial<ActionItem> = {}): ActionItem => ({
  kind: 'action', id: 'b1', name: 'Bash', input: { command: 'git push' }, children: [], result: { ok: true, content: 'pushed' }, ...over,
})

describe('ActionRow verdict', () => {
  it('marks a call you allowed', () => {
    render(<ActionRow item={call({ decision: { outcome: 'allow' } })} />)
    expect(screen.getByRole('button').textContent).toContain('✓ Allowed')
  })

  it('marks a call you denied, with your note shown when opened, and no failure label', async () => {
    render(<ActionRow item={call({ result: { ok: false, content: 'The user denied this' }, decision: { outcome: 'deny', note: 'Not on main' } })} />)
    const row = screen.getByRole('button')
    expect(row.textContent).toContain('✕ Denied')
    expect(row.textContent).toContain('with your note')
    expect(row.textContent).not.toContain('failed')
    expect(screen.queryByText('Not on main')).toBeNull()
    await userEvent.click(row)
    expect(screen.getByText('Your note')).toBeTruthy()
    expect(screen.getByText('Not on main')).toBeTruthy()
  })

  it('a denial without a note does not mention one', () => {
    render(<ActionRow item={call({ result: { ok: false, content: 'denied' }, decision: { outcome: 'deny' } })} />)
    expect(screen.getByRole('button').textContent).not.toContain('with your note')
  })

  it('a call that failed on its own still says failed and shows no verdict', () => {
    render(<ActionRow item={call({ result: { ok: false, content: 'boom' } })} />)
    const row = screen.getByRole('button')
    expect(row.textContent).toContain('failed')
    expect(row.textContent).not.toMatch(/Allowed|Denied/)
  })
})
