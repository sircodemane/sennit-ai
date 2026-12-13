// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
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
  appearance: { theme: 'system', accent: 'lagoon' },
  launch: { thinkingSummaries: false, promptSuggestions: false },
  workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} },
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

  it('parks the pattern when the tool is not a shell tool, and restores it', async () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const tool = () => within(personal).getAllByLabelText('Tool')[0] as HTMLInputElement
    const pattern = () => within(personal).getAllByLabelText('Pattern')[0] as HTMLInputElement
    await userEvent.clear(tool())
    await userEvent.type(tool(), 'WebFetch')
    expect(pattern().disabled).toBe(true)
    expect(pattern().value).toBe('git push')
    await userEvent.clear(tool())
    await userEvent.type(tool(), 'Bash')
    expect(pattern().disabled).toBe(false)
    expect(pattern().value).toBe('git push')
  })

  it('drops a parked pattern and an empty pattern from the posted payload', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const tools = within(personal).getAllByLabelText('Tool')
    await userEvent.clear(tools[0])
    await userEvent.type(tools[0], 'WebFetch')
    await userEvent.clear(within(personal).getAllByLabelText('Pattern')[1])
    expect(within(personal).getByText('No pattern: applies to every shell command.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const body = (post.mock.calls[0] as unknown as [string, Settings])[1]
    expect('pattern' in body.gates.personal[0]).toBe(false)
    expect(body.gates.personal[0].tool).toBe('WebFetch')
    expect('pattern' in body.gates.personal[1]).toBe(false)
    expect(body.gates.personal[2].pattern).toBe('git rebase')
  })

  it('explains that patterns match the words as written (M6)', () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const hint = within(personal).getByText(/Patterns match the words as written/)
    expect(hint.textContent).toBe('Patterns match the words as written: rm -rf does not match rm --recursive --force.')
  })

  it('enables the pattern for a shell tool written in another case', async () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const tool = within(personal).getAllByLabelText('Tool')[0] as HTMLInputElement
    const pattern = within(personal).getAllByLabelText('Pattern')[0] as HTMLInputElement
    for (const name of ['bash', 'SHELL', ' powershell ']) {
      await userEvent.clear(tool)
      await userEvent.type(tool, name)
      expect(pattern.disabled).toBe(false)
    }
  })

  it('shows what a files rule covers, and offers it as a suggestion', async () => {
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const hint = 'Covers Write, Edit, NotebookEdit and MultiEdit. Shell commands can still write files; add shell rules for those.'
    expect(within(personal).queryByText(hint)).toBeNull()
    const tool = within(personal).getAllByLabelText('Tool')[0] as HTMLInputElement
    await userEvent.clear(tool)
    await userEvent.type(tool, 'Files')
    expect(within(personal).getByText(hint)).toBeTruthy()
    expect(within(personal).queryByText('Unknown tool: this rule may never match')).toBeNull()
    const options = [...document.querySelectorAll('#gate-tool-suggestions option')].map((o) => o.getAttribute('value'))
    expect(options[0]).toBe('files')
  })

  it('warns about an unknown tool name without blocking Save', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    const personal = screen.getByRole('region', { name: 'Your tool gates' })
    const tool = within(personal).getAllByLabelText('Tool')[0] as HTMLInputElement
    const warning = 'Unknown tool: this rule may never match'
    for (const known of ['webfetch', 'Edit', 'mcp__github__create_issue', 'mcp__github__*', 'Shell']) {
      await userEvent.clear(tool)
      await userEvent.type(tool, known)
      expect(within(personal).queryByText(warning)).toBeNull()
    }
    await userEvent.clear(tool)
    await userEvent.type(tool, 'Shel')
    expect(within(personal).getByText(warning)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(post).toHaveBeenCalledTimes(1)
    expect((post.mock.calls[0] as unknown as [string, Settings])[1].gates.personal[0].tool).toBe('Shel')
  })

  it('marks an override whatever the case of the tool, and ignores a parked pattern', async () => {
    useSennit.setState({
      settings: { ...makeSettings(), gates: { personal: [...makeSettings().gates.personal, { id: 'w', tool: 'WebFetch', action: 'block' }], projects: {} } },
    })
    render(<SettingsPage />)
    await userEvent.selectOptions(screen.getByLabelText('Project'), 'p1')
    const project = screen.getByRole('region', { name: 'Rules for Alpha (/a)' })
    await userEvent.click(within(project).getByRole('button', { name: 'Add rule' }))
    await userEvent.type(within(project).getByLabelText('Tool'), 'Shell')
    await userEvent.type(within(project).getByLabelText('Pattern'), 'git push')
    expect(within(project).getByText('overrides your personal rule')).toBeTruthy()
    // Retype the tool as WebFetch: the pattern is parked, and the rule overrides the personal WebFetch rule.
    const tool = within(project).getByLabelText('Tool')
    await userEvent.clear(tool)
    await userEvent.type(tool, 'webfetch')
    expect((within(project).getByLabelText('Pattern') as HTMLInputElement).value).toBe('git push')
    expect(within(project).getByText('overrides your personal rule')).toBeTruthy()
  })

  it('marks a project rule that overrides a personal one', async () => {
    render(<SettingsPage />)
    await userEvent.selectOptions(screen.getByLabelText('Project'), 'p1')
    const project = screen.getByRole('region', { name: 'Rules for Alpha (/a)' })
    await userEvent.click(within(project).getByRole('button', { name: 'Add rule' }))
    await userEvent.type(within(project).getByLabelText('Tool'), 'shell')
    await userEvent.type(within(project).getByLabelText('Pattern'), 'git  push')
    await userEvent.selectOptions(within(project).getByLabelText('Action'), 'allow')
    expect(within(project).getByText('overrides your personal rule')).toBeTruthy()
  })

  it('saves the workflow gates with the rest', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    await userEvent.selectOptions(screen.getByLabelText('Plan review'), 'Go straight on')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const body = (post.mock.calls[0] as unknown as [string, Settings])[1]
    expect(body.workflow).toEqual({ gates: { planReview: 'auto', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} })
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

  it('saves the thinking summaries and suggestions options', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
    render(<SettingsPage />)
    expect(screen.getAllByText('Applies to sessions started or woken after the change.', { exact: false }).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByLabelText("Show Claude's thinking summaries"))
    await userEvent.click(screen.getByLabelText('Suggest my next message'))
    expect(screen.getByText(/Each suggestion is an extra small request on your account\./)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const [, body] = post.mock.calls[0] as unknown as [string, Settings]
    expect(body.launch).toEqual({ thinkingSummaries: true, promptSuggestions: true })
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

  it('shows which claude runs, and the script for an npm install', () => {
    useSennit.setState({ health: { ...health, claude: { ...health.claude, path: 'C:/node/node.exe', script: 'C:/npm/cli.js' } } })
    render(<SettingsPage />)
    expect(screen.getByText('C:/node/node.exe')).toBeTruthy()
    expect(screen.getByText('C:/npm/cli.js')).toBeTruthy()
  })

  it('shows the signed-in account with organization and plan', () => {
    useSennit.setState({ health: { ...health, account: { email: 'me@example.invalid', organization: 'Acme', subscriptionType: 'max' } } })
    render(<SettingsPage />)
    expect(screen.getByText('me@example.invalid · Acme · max plan')).toBeTruthy()
  })

  it('says no account is known before a session has started', () => {
    render(<SettingsPage />)
    expect(screen.getByText('Not known yet. It shows once a session has started.')).toBeTruthy()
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

  describe('Appearance', () => {
    const editGate = async () => {
      const personal = screen.getByRole('region', { name: 'Your tool gates' })
      await userEvent.type(within(personal).getAllByLabelText('Pattern')[0], ' --force')
    }
    const lastBody = (post: { mock: { calls: unknown[][] } }) => (post.mock.calls[post.mock.calls.length - 1] as unknown as [string, Settings])[1]

    it('has radio groups for theme and accent, with the current choice checked', () => {
      render(<SettingsPage />)
      const theme = screen.getByRole('radiogroup', { name: 'Theme' })
      expect(within(theme).getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
      expect(within(theme).getByRole('radio', { name: 'System' })).toBeTruthy()
      const accent = screen.getByRole('radiogroup', { name: 'Accent' })
      expect(within(accent).getByRole('radio', { name: 'Lagoon' }).getAttribute('aria-checked')).toBe('true')
      expect(within(accent).getAllByRole('radio')).toHaveLength(6)
    })

    it('applies and saves a theme at once, without the draft', async () => {
      const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      await editGate()
      await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
      expect(document.documentElement.dataset.theme).toBe('dark')
      expect(post).toHaveBeenCalledTimes(1)
      const body = lastBody(post)
      expect(body.appearance).toEqual({ theme: 'dark', accent: 'lagoon' })
      expect(body.gates).toEqual(makeSettings().gates)
    })

    it('offers every accent and applies Blossom at once', async () => {
      const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      const accents = within(screen.getByRole('radiogroup', { name: 'Accent' })).getAllByRole('radio')
      expect(accents.map((r) => r.textContent)).toEqual(['Lagoon', 'Iris', 'Marigold', 'Moss', 'Brick', 'Blossom'])
      await userEvent.click(screen.getByRole('radio', { name: 'Blossom' }))
      expect(document.documentElement.dataset.accent).toBe('blossom')
      expect(lastBody(post).appearance).toEqual({ theme: 'system', accent: 'blossom' })
    })

    it('does not warn "changed elsewhere" after its own appearance change', async () => {
      vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      await editGate()
      await userEvent.click(screen.getByRole('radio', { name: 'Iris' }))
      useSennit.setState({ settings: { ...makeSettings(), appearance: { theme: 'system', accent: 'iris' } } })
      await Promise.resolve()
      expect(screen.queryByText('Settings changed elsewhere')).toBeNull()
    })

    it('keeps the unsaved gate edit after an appearance change', async () => {
      vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      await editGate()
      await userEvent.click(screen.getByRole('radio', { name: 'Light' }))
      useSennit.setState({ settings: { ...makeSettings(), appearance: { theme: 'light', accent: 'lagoon' } } })
      const personal = screen.getByRole('region', { name: 'Your tool gates' })
      expect(within(personal).getByDisplayValue('git push --force')).toBeTruthy()
      expect(screen.queryByText('Settings changed elsewhere')).toBeNull()
      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
    })

    it('Save carries the latest appearance when the draft is stale', async () => {
      const post = vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      await editGate()
      // Another change arrives too, so the draft is flagged "elsewhere" and keeps its old appearance.
      useSennit.setState({ settings: { ...makeSettings(), sleepAfterMinutes: 99 } })
      expect(await screen.findByText('Settings changed elsewhere')).toBeTruthy()
      await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(post).toHaveBeenCalledTimes(2)
      const body = lastBody(post)
      expect(body.appearance.theme).toBe('dark')
      expect(body.gates.personal[0].pattern).toBe('git push --force')
    })

    describe('when saving fails', () => {
      afterEach(() => {
        delete document.documentElement.dataset.theme
        delete document.documentElement.dataset.accent
      })

      it('puts the choice back and says so', async () => {
        vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(500, 'nope'))
        render(<SettingsPage />)
        await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
        expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save the appearance")
        expect(useSennit.getState().settings?.appearance).toEqual({ theme: 'system', accent: 'lagoon' })
        expect(document.documentElement.dataset.theme).toBeUndefined()
        expect(document.documentElement.dataset.accent).toBe('lagoon')
        expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true')
      })

      it('rolls back to what the server confirmed when two overlapping choices both fail', async () => {
        const rejects: ((e: Error) => void)[] = []
        vi.spyOn(api, 'post').mockImplementation(() => new Promise((_res, rej) => void rejects.push(rej)))
        render(<SettingsPage />)
        await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
        await userEvent.click(screen.getByRole('radio', { name: 'Iris' }))
        expect(useSennit.getState().settings?.appearance).toEqual({ theme: 'dark', accent: 'iris' })
        await act(async () => rejects[0](new Error('a')))
        // The older failure does not roll back while a newer choice is pending.
        expect(useSennit.getState().settings?.appearance).toEqual({ theme: 'dark', accent: 'iris' })
        await act(async () => rejects[1](new Error('b')))
        expect(useSennit.getState().settings?.appearance).toEqual({ theme: 'system', accent: 'lagoon' })
        expect(document.documentElement.dataset.theme).toBeUndefined()
        expect(document.documentElement.dataset.accent).toBe('lagoon')
        expect(screen.getByRole('alert').textContent).toBe("Couldn't save the appearance")
      })
    })

    it('moves between options with the arrow keys', async () => {
      vi.spyOn(api, 'post').mockImplementation(async (_p, body) => body as never)
      render(<SettingsPage />)
      screen.getByRole('radio', { name: 'System' }).focus()
      await userEvent.keyboard('{ArrowRight}')
      expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true')
      expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Light' }))
    })
  })

  it('shows each project path in the picker and in the rules heading', async () => {
    useSennit.setState({
      homeDir: '/home/me',
      projects: [
        { id: 'a', name: 'app', path: '/home/me/work/app' },
        { id: 'b', name: 'app', path: '/srv/app' },
      ],
    })
    render(<SettingsPage />)
    const picker = within(screen.getByLabelText('Project'))
    expect(picker.getByRole('option', { name: 'app (~/work/app)' })).toBeTruthy()
    expect(picker.getByRole('option', { name: 'app (/srv/app)' })).toBeTruthy()
    await userEvent.selectOptions(screen.getByLabelText('Project'), 'a')
    expect(screen.getByRole('region', { name: 'Rules for app (~/work/app)' })).toBeTruthy()
  })
})
