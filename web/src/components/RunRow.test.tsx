// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { ActionItem } from '../timeline.ts'
import { RunRow } from './RunRow.tsx'

afterEach(cleanup)

const call = (id: string, file: string, done: boolean): ActionItem => ({
  kind: 'action', id, name: 'Read', input: { file_path: file }, children: [], ...(done ? { result: { ok: true, content: 'x' } } : {}),
})
const run = (actions: ActionItem[]) => ({ kind: 'run' as const, id: actions[0]!.id, actions })

describe('RunRow', () => {
  it('shows the summary and hides the calls until clicked', async () => {
    render(<RunRow item={run([call('1', 'a.ts', true), call('2', 'b.ts', true)])} />)
    const row = screen.getByRole('button', { name: /Read 2 files/ })
    expect(row.textContent).not.toContain('now:')
    expect(screen.queryByRole('button', { name: /Read a.ts/ })).toBeNull()
    await userEvent.click(row)
    expect(screen.getByRole('button', { name: /Read a.ts/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Read b.ts/ })).toBeTruthy()
  })

  it('names the call still waiting for a result', () => {
    render(<RunRow item={run([call('1', 'a.ts', true), call('2', 'b.ts', false)])} />)
    expect(screen.getByRole('button', { name: /Read 2 files/ }).textContent).toContain('now: b.ts')
  })

  it('counts a denied call in the summary, and marks it once opened', async () => {
    const denied: ActionItem = { ...call('2', 'b.ts', false), result: { ok: false, content: 'denied' }, decision: { outcome: 'deny' } }
    render(<RunRow item={run([call('1', 'a.ts', true), denied, call('3', 'c.ts', true)])} />)
    const row = screen.getByRole('button', { name: /Read 3 files \(1 denied\)/ })
    await userEvent.click(row)
    expect(screen.getByRole('button', { name: /Read b.ts/ }).textContent).toContain('✕ Denied')
  })
})
