// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActionItem } from '../timeline.ts'
import { AgentRow } from './AgentRow.tsx'
import { AgentViewContext } from './agentView.ts'

afterEach(cleanup)

const read: ActionItem = { kind: 'action', id: 'b', name: 'Read', input: { file_path: 'a.ts' }, children: [] }
const agent = (over: Partial<ActionItem> = {}): ActionItem => ({
  kind: 'action', id: 'a', name: 'Agent', input: { description: 'dig' }, children: [read], ...over,
})

describe('AgentRow inline', () => {
  it('shows description, now and count; children only after a click', async () => {
    render(<AgentRow item={agent()} />)
    const row = screen.getByRole('button', { name: /dig/ })
    expect(row.textContent).toContain('now: a.ts')
    expect(screen.getByTitle('tool calls').textContent).toBe('1')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: /Read a.ts/ })).toBeNull()
    await userEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /Read a.ts/ })).toBeTruthy()
  })

  it('shows the summary of a done agent only when opened', async () => {
    const done = agent({ result: { ok: true, content: 'x' }, task: { taskId: 't', status: 'completed', summary: 'All good' } as ActionItem['task'] })
    render(<AgentRow item={done} />)
    expect(screen.queryByText('All good')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /dig/ }))
    expect(screen.getByText('All good')).toBeTruthy()
  })
})

describe('AgentRow ending', () => {
  it('marks a failed agent and shows its status word', () => {
    render(<AgentRow item={agent({ result: { ok: false, content: 'boom' } })} />)
    const row = screen.getByRole('button', { name: /dig/ })
    expect(row.className).toContain('failed')
    expect(row.textContent).toContain('failed')
  })
  it('shows stopped without the failed mark', () => {
    render(<AgentRow item={agent({ stopped: true })} />)
    const row = screen.getByRole('button', { name: /dig/ })
    expect(row.className).not.toContain('failed')
    expect(row.textContent).toContain('stopped')
  })
})

describe('AgentRow panel', () => {
  it('selects on click, opens nothing, and reflects the selection', async () => {
    const select = vi.fn()
    render(
      <AgentViewContext.Provider value={{ mode: 'panel', selectedId: 'a', select }}>
        <AgentRow item={agent()} />
      </AgentViewContext.Provider>,
    )
    const row = screen.getByRole('button', { name: /dig/ })
    expect(row.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(row)
    expect(select).toHaveBeenCalledWith('a')
    expect(screen.queryByRole('button', { name: /Read a.ts/ })).toBeNull()
  })
})
