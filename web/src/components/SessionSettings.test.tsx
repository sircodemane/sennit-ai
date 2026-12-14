// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, SessionSummary, Settings } from '../../../shared/types.ts'
import { ApiError, post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { SessionSettings } from './SessionSettings.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)

const MODELS: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · Most capable' },
  { value: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
  { value: 'sonnet', displayName: 'Sonnet 5.5', supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku 5.5' },
]
const settings = (models: ModelInfo[] | null): Settings => ({
  gates: { personal: [], projects: {} }, defaults: {}, notifications: { desktop: false }, sleepAfterMinutes: 30, claudePath: null,
  cache: { models, account: null, cliVersion: null }, appearance: { theme: 'system', accent: 'lagoon' }, launch: { thinkingSummaries: false, promptSuggestions: false }, workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} },
})
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', projectId: 'p', title: 'My session', cwd: '/a', model: 'sonnet', effort: 'high', permissionMode: 'default',
  createdAt: 't', lastActiveAt: 't', state: 'idle', openDecisions: 0, liveTasks: [], ...over,
})

beforeEach(() => {
  mockPost.mockReset()
  useSennit.setState({ ...initialState, settings: settings(MODELS) })
})
afterEach(cleanup)

const chip = (name: RegExp) => screen.getByRole('button', { name })
const openMenu = async (name: RegExp) => {
  await userEvent.click(chip(name))
  return screen.getByRole('menu')
}

describe('SessionSettings', () => {
  it('shows model, effort and permission mode', () => {
    render(<SessionSettings session={summary()} />)
    expect(screen.getByRole('button', { name: 'Model: Sonnet 5.5' }).getAttribute('aria-haspopup')).toBe('menu')
    expect(screen.getByRole('button', { name: 'Effort: high effort' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: 'Permission mode: Ask first' })).toBeTruthy()
  })

  it('offers the fallback aliases when the model cache is empty, and no effort for a model without levels', async () => {
    useSennit.setState({ settings: settings(null) })
    render(<SessionSettings session={summary({ model: 'opus', effort: undefined })} />)
    expect(screen.queryByRole('button', { name: /^Effort:/ })).toBeNull()
    const menu = await openMenu(/^Model:/)
    expect(within(menu).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['default', 'opus', 'sonnet', 'haiku'])
  })

  it('still shows an effort the session has when the model’s levels are unknown', async () => {
    useSennit.setState({ settings: settings(null) })
    render(<SessionSettings session={summary({ model: 'opus', effort: 'high' })} />)
    const menu = await openMenu(/^Effort: high effort$/)
    expect(within(menu).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Model default', 'high'])
  })

  it('choosing a model posts the change', async () => {
    mockPost.mockResolvedValue(summary({ model: 'opus' }))
    render(<SessionSettings session={summary()} />)
    const menu = await openMenu(/^Model:/)
    expect(within(menu).getByRole('menuitemradio', { name: 'Sonnet 5.5' }).getAttribute('aria-checked')).toBe('true')
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Opus' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/settings', { model: 'opus' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(chip(/^Model:/))
  })

  it('Model default posts effort null', async () => {
    mockPost.mockResolvedValue(summary({ effort: undefined }))
    render(<SessionSettings session={summary()} />)
    const menu = await openMenu(/^Effort:/)
    expect(within(menu).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Model default', 'low', 'medium', 'high'])
    expect(within(menu).getByRole('menuitemradio', { name: 'high' }).getAttribute('aria-checked')).toBe('true')
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model default' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/settings', { effort: null })
  })

  it('the mode menu describes each mode and says gates still ask', async () => {
    render(<SessionSettings session={summary()} />)
    const menu = await openMenu(/^Permission mode:/)
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items).toHaveLength(5)
    expect(items[0]!.getAttribute('aria-checked')).toBe('true')
    expect(items[1]!.textContent).toContain('Accept edits')
    expect(items[1]!.textContent).toContain('acceptEdits')
    expect(items[1]!.textContent).toContain('Edits files without asking, but still asks before running commands.')
    expect(menu.textContent).not.toContain('bypassPermissions')
    expect(menu.lastElementChild?.textContent).toBe("Sennit's gates still ask in every mode.")
  })

  it('a refused change shows the reason in the menu and keeps the chip', async () => {
    const reason = 'Claude refused the permission mode change: not now'
    mockPost.mockRejectedValue(new ApiError(409, reason))
    render(<SessionSettings session={summary()} />)
    const menu = await openMenu(/^Permission mode:/)
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Plan only/ }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/settings', { permissionMode: 'plan' })
    const alert = await within(await screen.findByRole('menu')).findByRole('alert')
    expect(alert.textContent).toBe(reason)
    expect(chip(/^Permission mode:/).getAttribute('aria-label')).toBe('Permission mode: Ask first')
    expect(chip(/^Permission mode:/).hasAttribute('data-pending')).toBe(false)
  })

  it('the chip shows the chosen value dimmed until the post settles', async () => {
    let settle!: (s: SessionSummary) => void
    mockPost.mockReturnValue(new Promise((r) => (settle = r)))
    const { rerender } = render(<SessionSettings session={summary()} />)
    const menu = await openMenu(/^Permission mode:/)
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Accept edits/ }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(chip(/^Permission mode:/).getAttribute('aria-label')).toBe('Permission mode: Accept edits')
    expect(chip(/^Permission mode:/).hasAttribute('data-pending')).toBe(true)
    // The broadcast brings the saved value, then the post answers.
    rerender(<SessionSettings session={summary({ permissionMode: 'acceptEdits' })} />)
    settle(summary({ permissionMode: 'acceptEdits' }))
    await waitFor(() => expect(chip(/^Permission mode:/).hasAttribute('data-pending')).toBe(false))
    expect(chip(/^Permission mode:/).getAttribute('aria-label')).toBe('Permission mode: Accept edits')
  })

  it('Escape closes the menu', async () => {
    render(<SessionSettings session={summary()} />)
    await openMenu(/^Model:/)
    expect(chip(/^Model:/).getAttribute('aria-expanded')).toBe('true')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(chip(/^Model:/).getAttribute('aria-expanded')).toBe('false')
  })

  it('a click outside closes the menu', async () => {
    render(<><p>elsewhere</p><SessionSettings session={summary()} /></>)
    await openMenu(/^Effort:/)
    await userEvent.click(screen.getByText('elsewhere'))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
