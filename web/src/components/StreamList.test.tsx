// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionState, SessionSummary } from '../../../shared/types.ts'
import { ApiError, get, post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { featureView, task } from '../test/features.ts'
import { StreamList } from './StreamList.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id, projectId: 'p1', title: `Title ${id}`, cwd: '/a', model: 'default', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00Z', lastActiveAt: '2026-01-01T00:00:00Z', state: 'idle', openDecisions: 0, liveTasks: [],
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

  it('New session and Add project are outlined buttons that keep their names', () => {
    useSennit.setState({ projects: [project('p1', 'alpha')] })
    render(<StreamList />)
    for (const name of ['New session', 'Add project']) {
      const button = screen.getByRole('button', { name })
      expect(button.dataset.variant).toBe('outline')
      expect(button.textContent).toBe(`+ ${name}`)
    }
  })

  it('renames a project from its menu', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')] })
    render(<StreamList />)
    expect(screen.getByRole('button', { name: 'Menu for alpha' }).getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(screen.getByRole('button', { name: 'Menu for alpha' }))
    expect(screen.getByRole('button', { name: 'Menu for alpha' }).getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Project name' })
    await userEvent.clear(input)
    await userEvent.type(input, 'New name{Enter}')
    expect(mockPost).toHaveBeenCalledWith('/api/projects/p1/rename', { name: 'New name' })
  })

  it('does not post an empty project name, and Escape cancels the rename', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')] })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for alpha' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await userEvent.clear(screen.getByRole('textbox', { name: 'Project name' }))
    await userEvent.keyboard('{Enter}')
    expect(mockPost).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull()
  })

  it('deleting a project says how many sessions go with it and posts only after Yes', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a'), b: session('b') } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for alpha' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByText(
      "Delete project alpha? Its 2 sessions will be deleted too. Files in the folder are not touched, and Claude's own conversation history stays.",
    )).toBeTruthy()
    expect(mockPost).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }))
    expect(mockPost).toHaveBeenCalledWith('/api/projects/p1/delete', {})
  })

  it('the delete question leaves out sessions when there are none, and says "1 session" for one', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha'), project('p2', 'beta')], sessions: { a: session('a', { projectId: 'p2' }) } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for alpha' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByText('Delete project alpha? Files in the folder are not touched.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'No' }))
    await userEvent.click(screen.getByRole('button', { name: 'Menu for beta' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByText(/Its 1 session will be deleted too\./)).toBeTruthy()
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

  it("a session row's one opening control is its title button; the menu is a separate button", () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a') } })
    render(<StreamList />)
    const row = screen.getByRole('button', { name: 'Title a' }).closest('li')!
    expect(within(row).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Title a', 'Menu for Title a'])
    expect(row.getAttribute('role')).toBeNull()
    expect(row.getAttribute('tabindex')).toBeNull()
  })

  it('the menu, Rename, Delete, its question and the rename box never open the session', async () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a') } })
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu for Title a' }))
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await userEvent.click(screen.getByText('Delete this session?'))
    await userEvent.click(screen.getByRole('button', { name: 'No' }))
    await userEvent.click(screen.getByRole('button', { name: 'Menu for Title a' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Session title' })
    await userEvent.click(input)
    await userEvent.dblClick(input)
    expect(useSennit.getState().selectedSessionId).toBeNull()
    expect(mockPost).not.toHaveBeenCalledWith('/api/sessions/a/viewed', expect.anything())
  })

  it('shows the full error when hovering anywhere on an errored row, via its title button', () => {
    useSennit.setState({ projects: [project('p1', 'alpha')], sessions: { a: session('a', { state: 'error', error: 'x'.repeat(80) }) } })
    render(<StreamList />)
    expect(screen.getByRole('button', { name: 'Title a' }).getAttribute('title')).toBe('x'.repeat(80))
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

  it('hides the sessions a feature runs', () => {
    useSennit.setState({
      projects: [project('p1', 'alpha')],
      sessions: {
        a: session('a'),
        w: session('w', { workflow: { featureId: 'f1', role: 'requirements', kind: 'requirements' } }),
      },
    })
    render(<StreamList />)
    expect(screen.getByRole('button', { name: 'Title a' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Title w' })).toBeNull()
  })

  it('lists a feature under its project with its line', () => {
    const f = featureView({ tasks: [task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2, status: 'agent_review' }), task({ id: 't3', order: 3 }), task({ id: 't4', order: 4 })] })
    useSennit.setState({ projects: [project('p1', 'alpha'), project('p2', 'beta')], features: { f1: f } })
    render(<StreamList />)
    const group = screen.getByRole('group', { name: 'alpha' })
    expect(within(group).getByText('Export CSV')).toBeTruthy()
    expect(within(group).getByText('task 2/4 · agent review')).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'beta' })).queryByText('Export CSV')).toBeNull()
  })

  it('Quit with nothing working just quits', async () => {
    render(<StreamList />)
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }))
    await waitFor(() => expect(useSennit.getState().stopped).toBe(true))
    expect(mockPost).toHaveBeenCalledTimes(1)
  })
})
