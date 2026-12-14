// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProjectInfo, Settings } from '../../../shared/types.ts'
import { ApiError, get, post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { NewSessionForm } from './NewSessionForm.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

const proj: ProjectInfo = { id: 'p1', name: 'alpha', path: '/alpha' }
const settings = (over: Partial<Settings> = {}, models: ModelInfo[] | null = null): Settings => ({
  gates: { personal: [], projects: {} }, defaults: {}, notifications: { desktop: false }, sleepAfterMinutes: 30, claudePath: null,
  cache: { models, account: null, cliVersion: null }, appearance: { theme: 'system', accent: 'lagoon' }, launch: { thinkingSummaries: false, promptSuggestions: false }, workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} }, ...over,
})
const options = (name: string) => Array.from((screen.getByLabelText(name) as HTMLSelectElement).options).map((o) => o.value)

beforeEach(() => {
  mockGet.mockReset()
  mockPost.mockReset()
  mockGet.mockResolvedValue([{ path: '/alpha' }, { path: '/alpha-wt', branch: 'feat' }])
  useSennit.setState({ ...initialState, settings: settings(), projects: [proj] })
})
afterEach(cleanup)

const open = async (onDone = () => undefined) => {
  render(<NewSessionForm project={proj} onDone={onDone} />)
  await screen.findByRole('option', { name: /alpha-wt/ })
}

describe('NewSessionForm', () => {
  it('falls back to the four aliases when the model cache is empty', async () => {
    await open()
    expect(options('Model')).toEqual(['default', 'opus', 'sonnet', 'haiku'])
  })

  it('hides effort for a model without levels and resets it when switching', async () => {
    useSennit.setState({
      settings: settings({}, [
        { value: 'default', displayName: 'Default' },
        { value: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'high'] },
        { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['low'] },
      ]),
    })
    await open()
    expect(screen.queryByLabelText('Effort')).toBeNull()
    await userEvent.selectOptions(screen.getByLabelText('Model'), 'opus')
    await userEvent.selectOptions(screen.getByLabelText('Effort'), 'high')
    await userEvent.selectOptions(screen.getByLabelText('Model'), 'sonnet')
    expect((screen.getByLabelText('Effort') as HTMLSelectElement).value).toBe('')
    await userEvent.selectOptions(screen.getByLabelText('Model'), 'default')
    expect(screen.queryByLabelText('Effort')).toBeNull()
  })

  it('never offers bypassPermissions', async () => {
    await open()
    expect(options('Permission mode')).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'])
  })

  it('names each permission mode in plain words, with the raw name beside it', async () => {
    await open()
    const labels = Array.from((screen.getByLabelText('Permission mode') as HTMLSelectElement).options).map((o) => o.textContent)
    expect(labels).toEqual(['Ask first (default)', 'Accept edits (acceptEdits)', 'Plan only (plan)', 'Auto (auto)', "Don't ask (dontAsk)"])
  })

  it('describes the chosen permission mode under the picker, and says gates still ask', async () => {
    await open()
    const picker = screen.getByLabelText('Permission mode')
    const help = () => document.getElementById(picker.getAttribute('aria-describedby') ?? '')?.textContent ?? ''
    expect(help()).toMatch(/Asks you before each edit or command/)
    await userEvent.selectOptions(picker, 'dontAsk')
    expect(help()).toMatch(/is refused/)
    expect(help()).toMatch(/Sennit's gates still ask in every mode/)
  })

  it('prefills from the project defaults', async () => {
    useSennit.setState({
      settings: settings(
        { defaults: { p1: { model: 'opus', effort: 'high', permissionMode: 'plan' } } },
        [{ value: 'default', displayName: 'Default' }, { value: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'high'] }],
      ),
    })
    await open()
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('opus')
    expect((screen.getByLabelText('Effort') as HTMLSelectElement).value).toBe('high')
    expect((screen.getByLabelText('Permission mode') as HTMLSelectElement).value).toBe('plan')
    expect((screen.getByLabelText('Working folder') as HTMLSelectElement).value).toBe('/alpha')
  })

  it('creates the session, selects it and closes', async () => {
    const created = { id: 'new', projectId: 'p1', title: 'T', state: 'starting' }
    mockPost.mockResolvedValueOnce(created).mockResolvedValue({})
    const onDone = vi.fn()
    await open(onDone)
    await userEvent.selectOptions(screen.getByLabelText('Working folder'), '/alpha-wt')
    await userEvent.type(screen.getByLabelText('First prompt (optional)'), 'hello')
    await userEvent.click(screen.getByRole('button', { name: 'Start session' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions', {
      projectId: 'p1', cwd: '/alpha-wt', model: 'default', permissionMode: 'default', prompt: 'hello',
    })
    await waitFor(() => expect(useSennit.getState().selectedSessionId).toBe('new'))
    expect(onDone).toHaveBeenCalled()
  })

  it('says when the folders cannot be listed', async () => {
    mockGet.mockRejectedValue(new ApiError(500, 'boom'))
    render(<NewSessionForm project={proj} onDone={() => undefined} />)
    expect((await screen.findByRole('alert')).textContent).toBe('Could not list folders: boom')
  })

  it('shows a server error inline', async () => {
    mockPost.mockRejectedValue(new ApiError(400, 'Pick the project folder or one of its worktrees.'))
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Start session' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Pick the project folder or one of its worktrees.')
  })
})
