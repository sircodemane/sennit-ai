// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsPage } from './SettingsPage.tsx'
import * as api from '../api.ts'
import * as attention from '../attention.ts'
import { initialState, useSennit } from '../store.ts'
import type { Health, Settings } from '../../../shared/types.ts'

const starter = ['git push', 'git merge', 'git rebase', 'git reset --hard']
const makeSettings = (): Settings => ({
  gates: { personal: starter.map((pattern, i) => ({ id: `r${i}`, tool: 'shell', pattern, action: 'ask' as const })), projects: {} },
  defaults: { p1: { model: 'opus', permissionMode: 'default' } },
  notifications: { desktop: false },
  sleepAfterMinutes: 30,
  claudePath: null,
  cache: { models: null, account: null, cliVersion: '2.1.337' },
})
const health: Health = { claude: { status: 'ok', message: 'Claude Code 2.1.337 is ready.' }, account: null, store: { path: 'p', writable: true } }
const SLEEP = 'Sleep idle sessions after N minutes'

beforeEach(() => {
  useSennit.setState({
    ...initialState,
    settings: makeSettings(),
    health,
    view: 'settings',
    projects: [{ id: 'p1', name: 'Alpha', path: '/a' }],
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SettingsPage', () => {
  it('renders the four starter rules and the script-file note', () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    for (const p of starter) expect(within(personal).getByDisplayValue(p)).toBeTruthy()
    expect(
      screen.getByText(
        "Gates see the commands Claude runs directly. A script file Claude writes and then runs is opaque to gates; use Claude Code's sandbox and deny rules for that.",
      ),
    ).toBeTruthy()
  })

  it('disables the pattern for WebFetch and clears it when the tool changes', async () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    await userEvent.click(within(personal).getByRole('button', { name: 'Add rule' }))
    const last = within(personal).getAllByLabelText('Tool').length - 1
    const tool = () => within(personal).getAllByLabelText('Tool')[last]
    await userEvent.type(tool(), 'Bash')
    await userEvent.type(within(personal).getAllByLabelText('Pattern')[last], 'npm publish')
    await userEvent.clear(tool())
    await userEvent.type(tool(), 'WebFetch')
    const after = within(personal).getAllByLabelText('Pattern')[last] as HTMLInputElement
    expect(after.disabled).toBe(true)
    expect(after.value).toBe('')
  })

  it('marks a project rule that overrides a personal one', async () => {
    render(<SettingsPage />)
    await userEvent.selectOptions(screen.getByLabelText('Project'), 'p1')
    const project = screen.getByRole('region', { name: 'Rules for Alpha' })
    await userEvent.click(within(project).getByRole('button', { name: 'Add rule' }))
    await userEvent.type(within(project).getByLabelText('Tool'), 'shell')
    await userEvent.type(within(project).getByLabelText('Pattern'), 'git  push')
    await userEvent.selectOptions(within(project).getByLabelText('Action'), 'allow')
    expect(within(project).getByText('overrides your personal rule')).toBeTruthy()
  })

  it('saves the whole edited settings and shows Saved', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    const sleep = screen.getByLabelText(SLEEP)
    await userEvent.clear(sleep)
    await userEvent.type(sleep, '45')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(post).toHaveBeenCalledTimes(1)
    const [path, body] = post.mock.calls[0] as unknown as [string, Settings]
    expect(path).toBe('/api/settings')
    expect(body.sleepAfterMinutes).toBe(45)
    expect(body.defaults).toEqual(makeSettings().defaults)
    expect(body.cache.cliVersion).toBe('2.1.337')
    expect(body.gates.personal).toHaveLength(4)
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('shows the server message on a 400 and keeps the draft', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'sleepAfterMinutes must be at least 1'))
    render(<SettingsPage />)
    const sleep = screen.getByLabelText(SLEEP) as HTMLInputElement
    await userEvent.clear(sleep)
    await userEvent.type(sleep, '7')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain('sleepAfterMinutes must be at least 1')
    expect(sleep.value).toBe('7')
  })

  it('does not clobber a dirty draft when settings change elsewhere', async () => {
    render(<SettingsPage />)
    const sleep = screen.getByLabelText(SLEEP) as HTMLInputElement
    await userEvent.clear(sleep)
    await userEvent.type(sleep, '12')
    useSennit.setState({ settings: { ...makeSettings(), sleepAfterMinutes: 99 } })
    expect(await screen.findByText('Settings changed elsewhere')).toBeTruthy()
    expect(sleep.value).toBe('12')
    await userEvent.click(screen.getByRole('button', { name: 'Discard my changes' }))
    expect((screen.getByLabelText(SLEEP) as HTMLInputElement).value).toBe('99')
  })

  it('asks before leaving with unsaved changes', async () => {
    render(<SettingsPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(useSennit.getState().view).toBe('main')
    useSennit.setState({ view: 'settings' })
    await userEvent.type(screen.getByLabelText(SLEEP), '1')
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByText('Discard unsaved changes?')).toBeTruthy()
    expect(useSennit.getState().view).toBe('settings')
    await userEvent.click(screen.getByRole('button', { name: 'No' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }))
    expect(useSennit.getState().view).toBe('main')
  })

  it('leaves notifications off when the browser refuses permission', async () => {
    vi.stubGlobal('Notification', function () {})
    vi.spyOn(attention, 'requestDesktopPermission').mockResolvedValue('denied')
    render(<SettingsPage />)
    const toggle = screen.getByLabelText('Desktop notifications') as HTMLInputElement
    await userEvent.click(toggle)
    expect(toggle.checked).toBe(false)
    expect(screen.getByText('Your browser blocked notifications for this page.')).toBeTruthy()
  })

  it('turns notifications on when permission is granted', async () => {
    vi.stubGlobal('Notification', function () {})
    vi.spyOn(attention, 'requestDesktopPermission').mockResolvedValue('granted')
    render(<SettingsPage />)
    const toggle = screen.getByLabelText('Desktop notifications') as HTMLInputElement
    await userEvent.click(toggle)
    expect(toggle.checked).toBe(true)
  })

  it('disables the toggle when the browser has no Notification', () => {
    vi.stubGlobal('Notification', undefined)
    render(<SettingsPage />)
    expect((screen.getByLabelText('Desktop notifications') as HTMLInputElement).disabled).toBe(true)
  })

  it('shows the Claude Code path, its health line and Check again', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    render(<SettingsPage />)
    expect(screen.getByPlaceholderText('Find claude on PATH')).toBeTruthy()
    expect(screen.getByText('Claude Code 2.1.337 is ready.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(post).toHaveBeenCalledWith('/api/health/refresh')
  })

  it('saves an empty path as null', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    const path = screen.getByPlaceholderText('Find claude on PATH')
    await userEvent.type(path, 'C:/bin/claude.exe')
    await userEvent.clear(path)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((post.mock.calls[0] as unknown as [string, Settings])[1].claudePath).toBeNull()
  })
})
