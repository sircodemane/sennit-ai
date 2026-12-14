// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import * as api from '../api.ts'
import { handleServerEvent, initialState, useSennit } from '../store.ts'
import { featureView } from '../test/features.ts'
import { usePanelMode } from '../useWide.ts'
import type { Decision, EventEnvelope, Health, NormalizedEvent, SessionSummary } from '../../../shared/types.ts'

vi.mock('../useWide.ts', async (orig) => ({ ...(await orig<typeof import('../useWide.ts')>()), usePanelMode: vi.fn(() => 'inline') }))
vi.mock('./PluginFrame.tsx', () => ({ PluginFrame: () => <div data-testid="frame" /> }))
const mockMode = vi.mocked(usePanelMode)

const okHealth: Health = { claude: { status: 'ok', message: 'fine' }, account: null, store: { path: 'p', writable: true } }

beforeEach(() => {
  mockMode.mockReturnValue('inline')
  useSennit.setState({ ...initialState, health: okHealth, connection: 'open' })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('App', () => {
  it('renders the three regions', () => {
    render(<App />)
    expect(screen.getByRole('complementary', { name: 'Streams' })).toBeTruthy()
    expect(screen.getByRole('main', { name: 'Conversation' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: 'Needs you' })).toBeTruthy()
  })

  it('shows exactly the restart message when the connection says restarted', () => {
    useSennit.setState({ connection: 'restarted' })
    render(<App />)
    expect(screen.getByText('Sennit restarted: open the new link from the terminal.')).toBeTruthy()
  })

  it('shows the logo and message on the restarted page', () => {
    useSennit.setState({ connection: 'restarted' })
    render(<App />)
    const message = screen.getByRole('alert')
    expect(message.querySelector('svg')).not.toBeNull()
    expect(message.textContent).toContain('Sennit restarted: open the new link from the terminal.')
  })

  it('shows the logo and message on the stopped page', () => {
    useSennit.setState({ stopped: true })
    render(<App />)
    const message = screen.getByText('Sennit has stopped.').parentElement!
    expect(message.querySelector('svg')).not.toBeNull()
  })

  it('marks the session on screen viewed when its turn finishes (R20)', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
    vi.spyOn(api, 'get').mockResolvedValue([])
    const s = (state: 'working' | 'done_unread') => ({
      id: 'a', projectId: 'p', title: 'A', cwd: '/x', model: 'm', permissionMode: 'default' as const,
      createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', state, openDecisions: 0, liveTasks: [],
    })
    useSennit.setState({ sessions: { a: s('working') }, selectedSessionId: 'a' })
    render(<App />)
    useSennit.setState({ sessions: { a: s('done_unread') } })
    expect(post).toHaveBeenCalledWith('/api/sessions/a/viewed', {})
  })

  it('shows a Reconnecting bar when the connection is lost', () => {
    useSennit.setState({ connection: 'lost' })
    render(<App />)
    expect(screen.getByText('Reconnecting…')).toBeTruthy()
  })

  it('shows no health strip when claude is ok and the store is writable', () => {
    render(<App />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows no health strip when claude is only newer than tested (Settings carries that note)', () => {
    useSennit.setState({ health: { ...okHealth, claude: { status: 'newer', message: 'Newer than the version Sennit was tested with (2.1.339).' } } })
    render(<App />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the health message and refreshes on Check again', async () => {
    useSennit.setState({ health: { ...okHealth, claude: { status: 'missing', message: 'Claude Code was not found.' } } })
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    render(<App />)
    expect(screen.getByText('Claude Code was not found.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(post).toHaveBeenCalledWith('/api/health/refresh')
  })

  it('shows the settings page in place of the conversation and inbox, keeping the stream list', () => {
    useSennit.setState({ view: 'settings', settings: { gates: { personal: [], projects: {} }, defaults: {}, notifications: { desktop: false }, sleepAfterMinutes: 30, claudePath: null, cache: { models: null, account: null, cliVersion: null }, appearance: { theme: 'system', accent: 'lagoon' }, launch: { thinkingSummaries: false, promptSuggestions: false }, workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} } } })
    render(<App />)
    expect(screen.getByRole('main', { name: 'Settings' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: 'Streams' })).toBeTruthy()
    expect(screen.queryByRole('main', { name: 'Conversation' })).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Needs you' })).toBeNull()
  })

  it('shows the feature view when a feature is selected', () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    useSennit.setState({ features: { f1: featureView({ phase: 'requirements', requirementsSessionId: 's1' }) }, selectedFeatureId: 'f1', selectedSessionId: 's1' })
    render(<App />)
    const feature = screen.getByRole('region', { name: 'Feature' })
    expect(within(feature).getByRole('main', { name: 'Conversation' })).toBeTruthy()
  })

  it('shows a read-only store warning', () => {
    useSennit.setState({ health: { ...okHealth, store: { path: 'C:/x', writable: false } } })
    render(<App />)
    expect(screen.getByRole('alert').textContent).toContain('C:/x')
  })
})

describe('App with the subagent panel open in the middle range', () => {
  const summary = (): SessionSummary => ({
    id: 's1', projectId: 'p', title: 'My session', cwd: '/a', model: 'opus', permissionMode: 'default',
    createdAt: 't', lastActiveAt: 't', state: 'idle', openDecisions: 0, liveTasks: [],
  })
  const agents: NormalizedEvent[] = [{ type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'first' } }]
  const envelopes: EventEnvelope[] = agents.map((event, i) => ({ seq: i + 1, at: 't', event }))
  const decision = (id: string): Decision => ({
    id, sessionId: 's1', createdAt: new Date().toISOString(), kind: 'permission', toolName: 'Bash', input: { command: `echo ${id}` },
  })
  const open = (decisions: Decision[], mode: 'middle' | 'wide' | 'inline' = 'middle') => {
    mockMode.mockReturnValue(mode)
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1', events: { s1: envelopes }, decisions, agentPanel: { sessionId: 's1' } })
    return render(<App />)
  }
  // By selector: Testing Library gives a hidden element no accessible name, so it can't be found by role and name.
  const needsYou = () => document.querySelector<HTMLElement>('aside[aria-label="Needs you"]')!
  const tab = () => screen.queryByRole('button', { name: /^Needs you, / })
  const layout = () => needsYou().parentElement!

  it('in the middle range the open panel swaps Needs you for a tab', async () => {
    open([decision('d1'), decision('d2')])
    expect(needsYou().hidden).toBe(true)
    expect(layout().getAttribute('data-agents-open')).toBe('true')
    const button = screen.getByRole('button', { name: 'Needs you, 2 waiting' })
    expect(button.getAttribute('data-waiting')).toBe('true')
    await userEvent.click(button)
    expect(useSennit.getState().agentPanel).toBeNull()
    expect(needsYou().hidden).toBe(false)
    expect(screen.getByRole('complementary', { name: 'Needs you' })).toBe(needsYou())
    expect(layout().getAttribute('data-agents-open')).toBe('false')
    expect(tab()).toBeNull()
  })

  it('Esc on the tab closes the panel', async () => {
    open([])
    tab()!.focus()
    await userEvent.keyboard('{Escape}')
    expect(useSennit.getState().agentPanel).toBeNull()
    expect(needsYou().hidden).toBe(false)
  })

  it('the tab shows 0 in the muted style, and a decision arriving only updates the count', () => {
    open([])
    expect(tab()!.getAttribute('aria-label')).toBe('Needs you, 0 waiting')
    expect(tab()!.getAttribute('data-waiting')).toBe('false')
    act(() => useSennit.setState({ decisions: [decision('d1')] }))
    expect(tab()!.getAttribute('aria-label')).toBe('Needs you, 1 waiting')
    expect(tab()!.getAttribute('data-waiting')).toBe('true')
    expect(useSennit.getState().agentPanel).toEqual({ sessionId: 's1' })
    expect(needsYou().hidden).toBe(true)
  })

  it('keeps a half-typed note in Needs you through an open and close of the panel', async () => {
    mockMode.mockReturnValue('middle')
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1', events: { s1: envelopes }, decisions: [decision('d1')] })
    render(<App />)
    const note = () => needsYou().querySelector<HTMLInputElement>('input[aria-label="Note for Claude (optional)"]')!
    await userEvent.click(within(needsYou()).getByRole('button', { name: 'Add a note' }))
    await userEvent.type(note(), 'half typed')
    act(() => useSennit.setState({ agentPanel: { sessionId: 's1' } }))
    expect(needsYou().hidden).toBe(true)
    await userEvent.click(tab()!)
    expect(needsYou().hidden).toBe(false)
    expect(note().value).toBe('half typed')
  })

  it.each(['wide', 'inline'] as const)('closes the panel when the window leaves the middle range for %s', (mode) => {
    const { rerender } = open([decision('d1')])
    expect(tab()).not.toBeNull()
    mockMode.mockReturnValue(mode)
    rerender(<App />)
    expect(useSennit.getState().agentPanel).toBeNull()
    expect(needsYou().hidden).toBe(false)
    expect(tab()).toBeNull()
  })

  it.each(['wide', 'inline'] as const)('in %s mode shows no tab and keeps Needs you and the grid as they are', (mode) => {
    mockMode.mockReturnValue(mode)
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1', events: { s1: envelopes }, decisions: [decision('d1')] })
    render(<App />)
    expect(tab()).toBeNull()
    expect(needsYou().hidden).toBe(false)
    expect(layout().getAttribute('data-agents-open')).toBe('false')
  })
})

describe('NoticeStrip', () => {
  const text = "Sennit deleted the feature but couldn't remove its clone at C:\\w\\x. Remove it yourself."

  it('keeps the clone error on screen after the feature is gone', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => (path.endsWith('/unpushed') ? { count: 0 } : []) as never)
    vi.spyOn(api, 'post').mockResolvedValue({ cloneError: text })
    const f = featureView({ clone: { branch: 'b', path: 'C:\\w\\x', sessionCwd: 'C:\\w\\x', baseCommit: 'a' } })
    useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id })
    render(<App />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    handleServerEvent({ type: 'feature.removed', featureId: f.id })
    const notice = await screen.findByText(text)
    expect(useSennit.getState().selectedFeatureId).toBeNull()
    expect(notice.closest('[role="alert"]')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(text)).toBeNull()
  })

  it('renders nothing without a notice', () => {
    render(<App />)
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
  })
})

describe('App with a plugin open', () => {
  const ask = { id: 'k1', pluginId: 'p', pluginName: 'Diff viewer', ability: 'files.read' as const, what: 'read a.ts', detail: null, allowAlways: true, createdAt: 't' }
  const plug = { id: 'p', name: 'Diff viewer', description: '', currentVersion: 1, abilities: [], commands: [], gates: {}, abilitiesChanged: false, work: null, updatedAt: 't' }
  const session = { id: 's1', projectId: 'p1', title: 'Builder', cwd: '/x', model: 'm', permissionMode: 'default' as const, createdAt: 't', lastActiveAt: 't', state: 'idle' as const, openDecisions: 0, liveTasks: [] }

  beforeEach(() => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    vi.spyOn(api, 'post').mockResolvedValue(undefined)
  })

  it('on its own: PluginView in the middle and Needs you showing', () => {
    useSennit.setState({ plugins: { p: plug }, pluginAsks: [ask], openPlugin: { pluginId: 'p', projectId: 'p1', besideSessionId: null } })
    render(<App />)
    expect(screen.getByRole('region', { name: 'Plugin Diff viewer' })).toBeTruthy()
    expect(screen.queryByRole('main', { name: 'Conversation' })).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Needs you' }).hasAttribute('hidden')).toBe(false)
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2)
  })

  it('beside a session: conversation and PluginView, Needs you behind its tab with plugin asks counted', () => {
    useSennit.setState({
      plugins: { p: plug }, pluginAsks: [ask], sessions: { s1: session }, selectedSessionId: 's1',
      openPlugin: { pluginId: 'p', projectId: 'p1', besideSessionId: 's1' },
    })
    render(<App />)
    expect(screen.getByRole('main', { name: 'Conversation' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Plugin Diff viewer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Needs you, 1 waiting' })).toBeTruthy()
    expect(document.querySelector('[data-region="inbox"]')?.hasAttribute('hidden')).toBe(true)
  })

  // The chat column is about 520px: a subagent track beside it would leave the chat a sliver, so agents show inline.
  it.each(['wide', 'middle'] as const)('beside a session in %s mode: no subagent panel in the chat column, the plugin keeps Needs you\'s tab', (mode) => {
    mockMode.mockReturnValue(mode)
    const envelopes: EventEnvelope[] = [{ seq: 1, at: 't', event: { type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'first' } } }]
    useSennit.setState({
      plugins: { p: plug }, pluginAsks: [ask], sessions: { s1: session }, selectedSessionId: 's1', events: { s1: envelopes },
      agentPanel: { sessionId: 's1' },
      openPlugin: { pluginId: 'p', projectId: 'p1', besideSessionId: 's1' },
    })
    render(<App />)
    expect(screen.queryByRole('complementary', { name: 'Subagents' })).toBeNull()
    expect(screen.getByRole('main', { name: 'Conversation' }).textContent).toContain('first')
    expect(screen.getAllByRole('button', { name: /^Needs you, / })).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Plugin Diff viewer' })).toBeTruthy()
  })

  it('an ask closing removes it from the strip and Needs you', () => {
    useSennit.setState({ plugins: { p: plug }, pluginAsks: [ask], openPlugin: { pluginId: 'p', projectId: 'p1', besideSessionId: null } })
    render(<App />)
    act(() => handleServerEvent({ type: 'plugin.ask.closed', id: 'k1' } as never))
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
  })
})
