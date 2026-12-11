// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, get, post } from '../api.ts'
import type { TaskList, TaskRow } from '../backgroundTasks.ts'
import { TaskTray } from './TaskTray.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

const T = Date.parse('2026-12-10T10:00:00Z')
const row = (id: string, over: Partial<TaskRow> = {}): TaskRow => ({
  id, description: id, kind: 'local_bash', startedAt: new Date(T).toISOString(), status: 'running', ambient: false, hasOutput: true, ...over,
})
const list = (over: Partial<TaskList> = {}): TaskList => ({ running: [], watching: [], finished: [], ...over })
const flush = () => act(async () => { await Promise.resolve() })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(T + 65_000)
  mockGet.mockReset()
  mockGet.mockResolvedValue({ output: 'hello', totalBytes: 5, truncated: false })
  mockPost.mockReset()
  mockPost.mockResolvedValue({})
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const tray = (tasks: TaskList, onOpenAgent = vi.fn()) => render(<TaskTray sessionId="s1" tasks={tasks} onOpenAgent={onOpenAgent} />)

describe('TaskTray', () => {
  it('renders nothing with no tasks', () => {
    const { container } = tray(list())
    expect(container.childElementCount).toBe(0)
  })

  it('collapsed: count and descriptions', () => {
    tray(list({ running: [row('a', { description: 'npm run dev' }), row('b', { description: 'Watch CI' })] }))
    expect(screen.getByText('2 running in the background')).toBeTruthy()
    expect(screen.getByText('npm run dev · Watch CI')).toBeTruthy()
    expect(screen.queryByText('Stop')).toBeNull()
  })

  it('only watchers: muted Watching line, no running count', () => {
    tray(list({ watching: [row('w', { ambient: true })] }))
    expect(screen.getByText('◦ Watching (1)')).toBeTruthy()
    expect(screen.queryByText(/running in the background/)).toBeNull()
  })

  it('only finished: Nothing running · 2 finished with Clear, which posts clear-finished', async () => {
    tray(list({ finished: [row('a', { status: 'completed' }), row('b', { status: 'failed' })] }))
    expect(screen.getByText('Nothing running · 2 finished')).toBeTruthy()
    fireEvent.click(screen.getByText('Clear'))
    await flush()
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/tasks/clear-finished')
  })

  it('Stop posts and shows stopping…', async () => {
    tray(list({ running: [row('a')] }))
    fireEvent.click(screen.getByText(/running in the background/))
    expect(screen.getByText('1m 05s')).toBeTruthy()
    fireEvent.click(screen.getByText('Stop'))
    await flush()
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/tasks/a/stop')
    expect(screen.getByText('stopping…')).toBeTruthy()
  })

  it('opening a shell row polls output every 3 s while running and stops polling when closed', async () => {
    tray(list({ running: [row('a', { description: 'npm run dev' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('npm run dev'))
    await flush()
    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(mockGet).toHaveBeenCalledWith('/api/sessions/s1/tasks/a/output')
    expect(screen.getByText('hello')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mockGet).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText('npm run dev'))
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('reads output once more when the row leaves running', async () => {
    const r = tray(list({ running: [row('a', { description: 'npm run dev' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('npm run dev'))
    await flush()
    r.rerender(<TaskTray sessionId="s1" tasks={list({ finished: [row('a', { description: 'npm run dev', status: 'completed' })] })} onOpenAgent={vi.fn()} />)
    await flush()
    expect(mockGet).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('a poll that fails once keeps the output; two in a row show the error; a success clears it', async () => {
    tray(list({ running: [row('a', { description: 'npm run dev' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('npm run dev'))
    await flush()
    expect(screen.getByText('hello')).toBeTruthy()
    mockGet.mockRejectedValue(new Error("Couldn't reach Sennit. Check that it's still running."))
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(screen.getByText('hello')).toBeTruthy()
    expect(screen.queryByText(/Couldn't reach Sennit/)).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(screen.getByText(/Couldn't reach Sennit/)).toBeTruthy()
    mockGet.mockResolvedValue({ output: 'hello again', totalBytes: 11, truncated: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(screen.getByText('hello again')).toBeTruthy()
    expect(screen.queryByText(/Couldn't reach Sennit/)).toBeNull()
  })

  it('a failed Clear can be dismissed', async () => {
    mockPost.mockRejectedValue(new Error('nope'))
    tray(list({ finished: [row('a', { status: 'completed' })] }))
    fireEvent.click(screen.getByText('Clear'))
    await flush()
    expect(screen.getByText('nope')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByText('nope')).toBeNull()
  })

  it('a 409 shows its message in the output box', async () => {
    mockGet.mockRejectedValue(new ApiError(409, "Output isn't available after Claude restarted."))
    tray(list({ running: [row('a', { description: 'npm run dev' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('npm run dev'))
    await flush()
    expect(screen.getByText("Output isn't available after Claude restarted.")).toBeTruthy()
  })

  it('an agent row calls onOpenAgent; a main-session row has no link', () => {
    const onOpenAgent = vi.fn()
    tray(
      list({
        running: [
          row('g', { description: 'Review it', kind: 'local_agent', toolUseId: 'tu1', hasOutput: false }),
          row('m', { description: 'The main one', kind: 'local_agent', toolUseId: 'tu2', subagentType: 'main-session', hasOutput: false }),
        ],
      }),
      onOpenAgent,
    )
    fireEvent.click(screen.getByText(/running in the background/))
    expect(screen.getAllByText('agent ›')).toHaveLength(1)
    fireEvent.click(screen.getByText('Review it'))
    expect(onOpenAgent).toHaveBeenCalledWith('tu1')
    fireEvent.click(screen.getByText('The main one'))
    expect(onOpenAgent).toHaveBeenCalledTimes(1)
  })

  it('a task with no kind is an agent when its toolUseId is an Agent call', () => {
    const onOpenAgent = vi.fn()
    render(
      <TaskTray
        sessionId="s1"
        onOpenAgent={onOpenAgent}
        isAgentCall={(id) => id === 'tu1'}
        tasks={list({ running: [row('k', { description: 'Kindless', kind: undefined, toolUseId: 'tu1', hasOutput: false }), row('j', { description: 'Other', kind: undefined, toolUseId: 'tu9', hasOutput: false })] })}
      />,
    )
    fireEvent.click(screen.getByText(/running in the background/))
    expect(screen.getAllByText('agent ›')).toHaveLength(1)
    fireEvent.click(screen.getByText('Kindless'))
    expect(onOpenAgent).toHaveBeenCalledWith('tu1')
  })

  it('a failed Stop shows why on the row, and Stop is back; the next attempt clears it', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(409, 'Claude refused'))
    tray(list({ running: [row('a', { description: 'npm run dev' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('Stop'))
    await flush()
    expect(screen.getByText('Claude refused')).toBeTruthy()
    expect(screen.getByText('Stop')).toBeTruthy()
    fireEvent.click(screen.getByText('Stop'))
    expect(screen.queryByText('Claude refused')).toBeNull()
    expect(screen.getByText('stopping…')).toBeTruthy()
  })

  it('shows finished rows with their summary', () => {
    tray(list({ running: [row('r')], finished: [row('a', { description: 'npm test', status: 'completed', summary: '1598 passed' })] }))
    fireEvent.click(screen.getByText(/running in the background/))
    expect(screen.getByText('Finished (1)')).toBeTruthy()
    expect(screen.queryByText('1598 passed')).toBeNull()
    fireEvent.click(screen.getByText('Finished (1)'))
    expect(screen.getByText('done')).toBeTruthy()
    expect(screen.getByText('1598 passed')).toBeTruthy()
  })

  it('remembers open per session', () => {
    const r = tray(list({ running: [row('a')] }))
    fireEvent.click(screen.getByText(/running in the background/))
    expect(localStorage.getItem('sennit.tray.s1')).toBe('open')
    r.unmount()
    tray(list({ running: [row('a')] }))
    expect(screen.getByText('Stop')).toBeTruthy()
    cleanup()
    render(<TaskTray sessionId="s2" tasks={list({ running: [row('a')] })} onOpenAgent={vi.fn()} />)
    expect(screen.queryByText('Stop')).toBeNull()
  })
  it('shows the stored state of the session it is given when the session changes', () => {
    localStorage.setItem('sennit.tray.s2', 'open')
    const r = tray(list({ running: [row('a')] }))
    expect(screen.queryByText('Stop')).toBeNull()
    r.rerender(<TaskTray sessionId="s2" tasks={list({ running: [row('a')] })} onOpenAgent={vi.fn()} />)
    expect(screen.getByText('Stop')).toBeTruthy()
  })

  describe('the Finished fold opens when a row with an open output box finishes', () => {
    const shell = (id: string, status: TaskRow['status'] = 'running') => row(id, { description: `cmd ${id}`, status })
    const rerender = (r: ReturnType<typeof tray>, tasks: TaskList) => r.rerender(<TaskTray sessionId="s1" tasks={tasks} onOpenAgent={vi.fn()} />)
    const fold = () => screen.getByText('Finished (1)').closest('button')!

    it('a running shell row with its output open finishes: the Finished fold opens and the box stays', async () => {
      const r = tray(list({ running: [shell('a'), shell('b')] }))
      fireEvent.click(screen.getByText(/running in the background/))
      fireEvent.click(screen.getByText('cmd a'))
      await flush()
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      await flush()
      expect(fold().getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('hello').tagName).toBe('PRE')
    })

    it('a row finishing with no box open leaves the fold closed', async () => {
      const r = tray(list({ running: [shell('a'), shell('b')] }))
      fireEvent.click(screen.getByText(/running in the background/))
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      await flush()
      expect(fold().getAttribute('aria-expanded')).toBe('false')
    })

    it('after the user closes the auto-opened fold, it stays closed', async () => {
      const r = tray(list({ running: [shell('a'), shell('b')] }))
      fireEvent.click(screen.getByText(/running in the background/))
      fireEvent.click(screen.getByText('cmd a'))
      await flush()
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      await flush()
      fireEvent.click(fold())
      expect(fold().getAttribute('aria-expanded')).toBe('false')
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      expect(fold().getAttribute('aria-expanded')).toBe('false')
      rerender(r, list({ running: [shell('b'), shell('c')], finished: [shell('a', 'completed')] }))
      expect(fold().getAttribute('aria-expanded')).toBe('false')
    })

    it('a row with its box open that finishes while the tray is closed: the fold is open when the tray opens', async () => {
      const r = tray(list({ running: [shell('a'), shell('b')] }))
      fireEvent.click(screen.getByText(/running in the background/))
      fireEvent.click(screen.getByText('cmd a'))
      await flush()
      fireEvent.click(screen.getByText(/running in the background/))
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      await flush()
      fireEvent.click(screen.getByText(/running in the background/))
      await flush()
      expect(fold().getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('hello')).toBeTruthy()
    })

    it('the fold returns open after the only-finished view when a finished row has its box open', async () => {
      const r = tray(list({ running: [shell('a')] }))
      fireEvent.click(screen.getByText(/running in the background/))
      fireEvent.click(screen.getByText('cmd a'))
      await flush()
      rerender(r, list({ finished: [shell('a', 'completed')] }))
      await flush()
      expect(screen.queryByText('Finished (1)')).toBeNull()
      expect(screen.getByText('hello')).toBeTruthy()
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      await flush()
      expect(fold().getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('hello')).toBeTruthy()
    })

    it('the fold returns closed after the only-finished view when no finished row has its box open', () => {
      const r = tray(list({ finished: [shell('a', 'completed')] }))
      fireEvent.click(screen.getByText(/finished/))
      rerender(r, list({ running: [shell('b')], finished: [shell('a', 'completed')] }))
      expect(fold().getAttribute('aria-expanded')).toBe('false')
    })
  })

  describe('a failed Clear', () => {
    const done = (id: string) => row(id, { status: 'completed' })
    const rerender = (r: ReturnType<typeof tray>, tasks: TaskList) => r.rerender(<TaskTray sessionId="s1" tasks={tasks} onOpenAgent={vi.fn()} />)
    /** The line just below the one holding Clear. */
    const belowClear = () => screen.getByText('Clear').parentElement!.nextElementSibling

    it('a failed Clear shows why under the header, and the next Clear hides it', async () => {
      mockPost.mockRejectedValueOnce(new ApiError(500, 'disk full'))
      tray(list({ finished: [done('a')] }))
      fireEvent.click(screen.getByText(/finished/))
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      const err = screen.getByRole('alert')
      expect(err.textContent).toContain('disk full')
      expect(belowClear()).toBe(err)
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      expect(screen.queryByText('disk full')).toBeNull()
    })

    it('a plain Error shows its message too', async () => {
      mockPost.mockRejectedValueOnce(new Error('disk full'))
      tray(list({ finished: [done('a')] }))
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      expect(screen.getByRole('alert').textContent).toContain('disk full')
    })

    it('shows under the header while the tray is closed', async () => {
      mockPost.mockRejectedValueOnce(new ApiError(500, 'disk full'))
      tray(list({ finished: [done('a')] }))
      expect(screen.getByText(/finished/).closest('button')!.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      expect(belowClear()).toBe(screen.getByRole('alert'))
    })

    it('stays when Clear moves from the header to the Finished fold', async () => {
      mockPost.mockRejectedValueOnce(new ApiError(500, 'disk full'))
      const r = tray(list({ finished: [done('a')] }))
      fireEvent.click(screen.getByText(/finished/))
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      rerender(r, list({ running: [row('b')], finished: [done('a')] }))
      expect(screen.getByText('Finished (1)')).toBeTruthy()
      expect(belowClear()).toBe(screen.getByRole('alert'))
    })

    it('a successful Clear shows nothing', async () => {
      tray(list({ finished: [done('a')] }))
      fireEvent.click(screen.getByText('Clear'))
      await flush()
      expect(belowClear()).toBeNull()
    })
  })
})
