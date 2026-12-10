// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, post } from '../api.ts'
import type { ActionItem } from '../timeline.ts'
import { SubagentPanel } from './SubagentPanel.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), post: vi.fn() }))
const mockPost = vi.mocked(post)
beforeEach(() => mockPost.mockResolvedValue({}))
afterEach(cleanup)

const none = new Set<string>()

const read = (id: string, file: string): ActionItem => ({ kind: 'action', id, name: 'Read', input: { file_path: file }, children: [] })
const agent = (id: string, description: string, over: Partial<ActionItem> = {}): ActionItem => ({
  kind: 'action', id, name: 'Agent', input: { description }, children: [], ...over,
})

describe('SubagentPanel', () => {
  const first = agent('a1', 'dig', { result: { ok: true, content: 'x' }, children: [read('r1', 'a.ts'), read('r2', 'b.ts')] })
  const second = agent('a2', 'probe', { children: [read('r3', 'c.ts')] })

  it('lists running agents before finished ones, marks the selected one and shows its folded items', async () => {
    render(<SubagentPanel agents={[first, second]} selectedId="a1" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    const entriesOf = () => within(panel).getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'))
    expect(entriesOf().map((b) => b.getAttribute('title'))).toEqual(['probe']) // Finished starts collapsed
    await userEvent.click(within(panel).getByRole('button', { name: /Finished \(1\)/ }))
    const entries = entriesOf()
    expect(entries.map((b) => b.getAttribute('title'))).toEqual(['probe', 'dig'])
    expect(entries[1]!.getAttribute('aria-pressed')).toBe('true')
    expect(entries[0]!.getAttribute('aria-pressed')).toBe('false')
    expect(within(panel).getByRole('button', { name: /Read 2 files/ })).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: /Read c.ts/ })).toBeNull()
  })

  it('calls onSelect with the clicked agent', async () => {
    const onSelect = vi.fn()
    render(<SubagentPanel agents={[first, second]} selectedId="a1" sessionId="s1" cleared={none} onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: /probe/ }))
    expect(onSelect).toHaveBeenCalledWith('a2')
  })

  it('shows the selected agent summary after its items', () => {
    const summed = agent('a3', 'sum', { children: [read('r4', 'd.ts')], task: { status: 'completed', summary: 'all done' } })
    render(<SubagentPanel agents={[summed]} selectedId="a3" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const row = screen.getByRole('button', { name: /Read d.ts/ })
    expect(row.compareDocumentPosition(screen.getByText('all done')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens a nested agent in place', async () => {
    const outer = agent('a4', 'outer', { children: [agent('n1', 'inner', { children: [read('r5', 'e.ts')] })] })
    render(<SubagentPanel agents={[outer]} selectedId="a4" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const inner = screen.getByRole('button', { name: /inner/ })
    expect(inner.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(inner)
    expect(screen.getByRole('button', { name: /Read e.ts/ })).toBeTruthy()
  })

  it('with no agents renders an empty Subagents aside', () => {
    render(<SubagentPanel agents={[]} selectedId={undefined} sessionId="s1" cleared={none} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    expect(within(panel).queryAllByRole('button')).toHaveLength(0)
    expect(panel.textContent).toBe('')
  })
  it('finished agents sit under Finished (N) with Clear, which posts clear-finished', async () => {
    render(<SubagentPanel agents={[first, second]} selectedId="a2" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    const fold = within(panel).getByRole('button', { name: /Finished \(1\)/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(within(panel).queryByRole('button', { name: /dig/ })).toBeNull()
    await userEvent.click(fold)
    expect(within(panel).getByRole('button', { name: /dig/ })).toBeTruthy()
    await userEvent.click(within(panel).getByRole('button', { name: 'Clear' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/tasks/clear-finished')
    await userEvent.click(fold)
    expect(within(panel).queryByRole('button', { name: /dig/ })).toBeNull()
    expect(within(panel).getByRole('button', { name: /probe/ })).toBeTruthy()
  })

  it('a failed Clear shows why under the Finished fold, and a Clear that succeeds hides it', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(500, 'disk full'))
    render(<SubagentPanel agents={[first, second]} selectedId="a2" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    const clearButton = within(panel).getByRole('button', { name: 'Clear' })
    await userEvent.click(clearButton)
    const err = within(panel).getByText('disk full')
    expect(err.getAttribute('title')).toBe('disk full')
    expect(clearButton.parentElement!.nextElementSibling).toBe(err)
    await userEvent.click(clearButton)
    expect(within(panel).queryByText('disk full')).toBeNull()
  })

  it('a selected finished agent still shows its detail under the collapsed fold', () => {
    render(<SubagentPanel agents={[first, second]} selectedId="a1" sessionId="s1" cleared={none} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    expect(within(panel).getByRole('button', { name: /Finished \(1\)/ }).getAttribute('aria-expanded')).toBe('false')
    expect(within(panel).getByRole('button', { name: /Read 2 files/ })).toBeTruthy()
  })

  it('a cleared finished agent is hidden; a cleared id that is running again is shown', () => {
    render(<SubagentPanel agents={[first, second]} selectedId="a2" sessionId="s1" cleared={new Set(['a1', 'a2'])} onSelect={() => {}} />)
    const panel = screen.getByRole('complementary', { name: 'Subagents' })
    expect(within(panel).queryByRole('button', { name: /dig/ })).toBeNull()
    expect(within(panel).queryByRole('button', { name: /Finished/ })).toBeNull()
    expect(within(panel).getByRole('button', { name: /probe/ })).toBeTruthy()
  })

  describe('with onClose (the middle range)', () => {
    const withClose = (agents: ActionItem[] = [first, second]) => {
      const onClose = vi.fn()
      render(<SubagentPanel agents={agents} selectedId="a2" sessionId="s1" cleared={none} onSelect={() => {}} onClose={onClose} />)
      return { onClose, panel: screen.getByRole('complementary', { name: 'Subagents' }) }
    }

    it('always has the Subagents heading and a × that calls onClose, even with nothing listed', async () => {
      const { onClose, panel } = withClose([])
      expect(within(panel).getByRole('heading', { name: 'Subagents' })).toBeTruthy()
      await userEvent.click(within(panel).getByRole('button', { name: 'Close subagents' }))
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('Esc inside the panel calls onClose and prevents the default', () => {
      const { onClose } = withClose()
      const notCancelled = fireEvent.keyDown(screen.getByRole('button', { name: /probe/ }), { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(notCancelled).toBe(false)
    })

    it('other keys do nothing', () => {
      const { onClose } = withClose()
      fireEvent.keyDown(screen.getByRole('button', { name: /probe/ }), { key: 'Enter' })
      expect(onClose).not.toHaveBeenCalled()
    })

    it('Esc in an input, textarea, select or editable text inside the panel does not close it', () => {
      const { onClose, panel } = withClose()
      for (const make of [
        () => document.createElement('input'),
        () => document.createElement('textarea'),
        () => document.createElement('select'),
        () => {
          const div = document.createElement('div')
          div.setAttribute('contenteditable', 'true')
          return div
        },
      ]) {
        const el = panel.appendChild(make())
        fireEvent.keyDown(el, { key: 'Escape' })
        el.remove()
      }
      expect(onClose).not.toHaveBeenCalled()
    })

    it('an Esc already defaultPrevented does not close it', () => {
      const { onClose } = withClose()
      const target = screen.getByRole('button', { name: /probe/ })
      target.addEventListener('keydown', (e) => e.preventDefault())
      fireEvent.keyDown(target, { key: 'Escape' })
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('without onClose has no × and ignores Esc', () => {
    render(<SubagentPanel agents={[first, second]} selectedId="a2" sessionId="s1" cleared={none} onSelect={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Close subagents' })).toBeNull()
    expect(fireEvent.keyDown(screen.getByRole('button', { name: /probe/ }), { key: 'Escape' })).toBe(true)
  })
})
