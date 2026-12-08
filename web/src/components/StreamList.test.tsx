// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionState, SessionSummary } from '../../../shared/types.ts'
import { ApiError, get, post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { StreamList } from './StreamList.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id, projectId: 'p1', title: `Title ${id}`, cwd: '/a', model: 'default', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00Z', lastActiveAt: '2026-01-01T00:00:00Z', state: 'idle', openDecisions: 0, backgroundTasks: 0,
  ...over,
})
const project = (id: string, name: string) => ({ id, name, path: `/${name}` })

beforeEach(() => {
  mockGet.mockReset()
  mockPost.mockReset()
  mockPost.mockResolvedValue({})
  mockGet.mockResolvedValue([])
  useSennit.setState({ ...initialState, connection: 'open' })
})
afterEach(cleanup)

describe('StreamList', () => {
  it('groups sessions by project in added order, newest active first', () => {
    useSennit.setState({
      projects: [project('p2', 'beta'), project('p1', 'alpha')],
      sessions: {
        a: session('a', { lastActiveAt: '2026-01-01T00:00:00Z' }),
        b: session('b', { lastActiveAt: '2026-02-01T00:00:00Z' }),
        c: session('c', { projectId: 'p2' }),
      },
    })
    render(<StreamList />)
    const groups = screen.getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['beta', 'alpha'])
    expect(within(groups[1]).getAllByRole('button', { name: /^Title/ }).map((b) => b.textContent)).toEqual(['Title b', 'Title a'])
  })

  it('labels every state and flags interrupted sessions', () => {
    const states: [SessionState, string][] = [
      ['working', 'working'], ['needs_you', 'needs you'], ['done_unread', 'done (unread)'],
      ['idle', 'idle'], ['asleep', 'asleep'], ['starting', 'starting'], ['error', 'error'],
    ]
    useSennit.setState({
      projects: [project('p1', 'alpha')],
      sessions: Object.fromEntries(
        states.map(([state], i) => [`s${i}`, session(`s${i}`, { state, interruptedByShutdown: state === 'idle', error: state === 'error' ? 'boom' : undefined })]),
      ),
    })
    render(<StreamList />)
    for (const [, label] of states) expect(screen.getAllByRole('img', { name: label }).length).toBeGreaterThan(0)
    expect(screen.getByText('Interrupted when Sennit stopped')).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
  })

  it('shows the logo and name at the top', () => {
    const { container } = render(<StreamList />)
    expect(screen.getByText('Sennit')).toBeTruthy()
    expect(container.querySelector('svg')).toBeTruthy()
  })

  it('shows each project path under its name, home as ~, full path on hover', () => {
    useSennit.setState({ homeDir: '/home/ana', projects: [{ id: 'p1', name: 'app', path: '/home/ana/work/app' }] })
    render(<StreamList />)
    expect(screen.getByText('~/work/app').getAttribute('title')).toBe('/home/ana/work/app')
  })

  it('shows what a session is doing on its second line, from the summary alone', () => {
    useSennit.setState({
      projects: [project('p1', 'alpha')],
      sessions: { a: session('a', { state: 'working', activity: { kind: 'tool', tool: 'Bash', summary: 'npm test' } }) },
      events: {},
    })
    render(<StreamList />)
    expect(screen.getByText('Running Bash: npm test')).toBeTruthy()
  })

  it('makes the title bold and shows a count for a session that needs you', () => {
    useSennit.setState({
      projects: [project('p1', 'alpha')],
      sessions: { a: session('a', { state: 'needs_you', openDecisions: 2 }), b: session('b') },
    })
    render(<StreamList />)
    expect(screen.getByRole('button', { name: 'Title a' }).className).toContain('hot')
    expect(screen.getByRole('button', { name: 'Title b' }).className).not.toContain('hot')
    expect(screen.getByText('2')).toBeTruthy()
  })

  it('keeps New session per project', () => {
    useSennit.setState({ projects: [project('p1', 'alpha'), project('p2', 'beta')] })
    render(<StreamList />)
    for (const g of screen.getAllByRole('group')) expect(within(g).getByRole('button', { name: 'New session' })).toBeTruthy()
  })

  it('puts Add project, Settings and Quit at the bottom', () => {
    render(<StreamList />)
    for (const name of ['Add project', 'Settings', 'Quit']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('selecting a session posts /viewed and fetches its events once', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a') } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Title a' }))
    await userEvent.click(screen.getByRole('button', { name: 'Title a' }))
    expect(useSennit.getState().selectedSessionId).toBe('a')
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/a/viewed', {})
    expect(mockGet.mock.calls.filter(([p]) => p === '/api/sessions/a/events')).toHaveLength(1)
  })

  it('renames a session', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a') } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for Title a' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Session title' })
    await userEvent.clear(input)
    await userEvent.type(input, 'New name{Enter}')
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/a/rename', { title: 'New name' })
  })

  it('asks before deleting', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a') } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for Title a' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(mockPost).not.toHaveBeenCalledWith('/api/sessions/a/delete', expect.anything())
    expect(screen.getByText('Delete this session?')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/a/delete', {})
  })

  it('the gear opens settings', async () => {
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(useSennit.getState().view).toBe('settings')
  })

  it('Quit with a 409 asks, then re-posts with confirm: true and shows the stopped state', async () => {
    useSennit.setState({ sessions: { a: session('a', { state: 'working' }), b: session('b', { state: 'working' }), c: session('c') } })
    mockPost.mockRejectedValueOnce(new ApiError(409, 'Conflict', { working: 3 }))
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }))
    expect(mockPost).toHaveBeenCalledWith('/api/quit', {})
    expect(screen.getByText('3 sessions are working. Stop them and quit?')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Stop and quit' }))
    expect(mockPost).toHaveBeenLastCalledWith('/api/quit', { confirm: true })
    await waitFor(() => expect(useSennit.getState().stopped).toBe(true))
  })

  it('Quit falls back to the store count when the 409 has no count', async () => {
    useSennit.setState({ sessions: { a: session('a', { state: 'working' }) } })
    mockPost.mockRejectedValueOnce(new ApiError(409, 'Conflict'))
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }))
    expect(screen.getByText('1 sessions are working. Stop them and quit?')).toBeTruthy()
  })

  it('Quit with nothing working just quits', async () => {
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }))
    await waitFor(() => expect(useSennit.getState().stopped).toBe(true))
    expect(mockPost).toHaveBeenCalledTimes(1)
  })
})
