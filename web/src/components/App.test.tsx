// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.tsx'
import * as api from '../api.ts'
import { handleServerEvent, initialState, useSennit } from '../store.ts'
import { featureView } from '../test/features.ts'
import type { Health } from '../../../shared/types.ts'

const okHealth: Health = { claude: { status: 'ok', message: 'fine' }, account: null, store: { path: 'p', writable: true } }

beforeEach(() => useSennit.setState({ ...initialState, health: okHealth, connection: 'open' }))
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
      createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', state, openDecisions: 0, backgroundTasks: 0,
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
    useSennit.setState({ view: 'settings', settings: { gates: { personal: [], projects: {} }, defaults: {}, notifications: { desktop: false }, sleepAfterMinutes: 30, claudePath: null, cache: { models: null, account: null, cliVersion: null }, appearance: { theme: 'system', accent: 'lagoon' }, launch: { thinkingSummaries: false, promptSuggestions: false }, workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto' }, projects: {} } } })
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
