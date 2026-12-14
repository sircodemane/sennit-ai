// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ability, PluginAsk, PluginSummary } from '../../../shared/plugins.ts'
import * as api from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { PluginView } from './PluginView.tsx'

type FrameProps = { source: string; revision: number; onManifest?: (abilities: Ability[]) => void }
const frame = vi.hoisted(() => ({ props: null as FrameProps | null }))
vi.mock('./PluginFrame.tsx', () => ({
  PluginFrame: (p: FrameProps) => {
    frame.props = p
    return <div data-testid="frame">{`${p.source}:${p.revision}`}</div>
  },
}))
vi.mock('../pluginActions.ts', () => ({ editWithAgent: vi.fn(), closePlugin: vi.fn() }))

const plugin = (over: Partial<PluginSummary> = {}): PluginSummary => ({
  id: 'p', name: 'Diff viewer', description: '', currentVersion: 2, abilities: ['files.read', 'data'], commands: [], gates: {}, abilitiesChanged: false, work: null, updatedAt: 't', ...over,
})
const ask: PluginAsk = { id: 'k1', pluginId: 'p', pluginName: 'Diff viewer', ability: 'files.read', what: 'read a.ts', detail: null, allowAlways: true, createdAt: 't' }

function open(besideSessionId: string | null, p: PluginSummary, extra: Partial<typeof initialState> = {}) {
  useSennit.setState({
    ...initialState,
    projects: [{ id: 'p1', name: 'One', path: '/one' }, { id: 'p2', name: 'Two', path: '/two' }],
    plugins: { p },
    workRevision: { p: 4 },
    openPlugin: { pluginId: 'p', projectId: 'p1', besideSessionId },
    ...extra,
  })
}

let post: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
  vi.spyOn(api, 'get').mockResolvedValue([
    { number: 1, note: 'first', savedAt: 't', abilities: [] },
    { number: 2, note: 'second', savedAt: 't', abilities: [] },
  ])
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PluginView commands', () => {
  it('lists each command under the commands row with its approval', async () => {
    open(null, plugin({
      abilities: ['commands'],
      commands: [
        { name: 'build', argv: ['npm.exe', 'run', 'my build'], approved: true },
        { name: 'test', argv: ['vitest'], approved: false },
      ],
    }))
    render(<PluginView />)
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    const build = screen.getByText('build').closest('li')!
    expect(build.textContent).toContain('npm.exe run "my build"')
    expect(build.textContent).toContain('approved')
    expect(build.textContent).not.toContain('asks before')
    const test = screen.getByText('test').closest('li')!
    expect(test.textContent).toContain('vitest')
    expect(test.textContent).toContain('asks before its first run')
  })

  it('shows no command lines for a plugin with no commands', async () => {
    open(null, plugin({ abilities: ['commands'], commands: [] }))
    render(<PluginView />)
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })
})

describe('PluginView', () => {
  it('shows the saved version on its own, with no watcher', async () => {
    open(null, plugin())
    render(<PluginView />)
    expect(screen.getByTestId('frame').textContent).toBe('version:4')
    expect(post).not.toHaveBeenCalledWith('/api/plugins/p/watch')
  })

  it('shows the work folder beside the holder, watching it and unwatching on unmount and pagehide', async () => {
    open('s1', plugin({ work: { holderSessionId: 's1', baseVersion: 2 } }), { sessions: { s1: { id: 's1' } as never } })
    const { unmount } = render(<PluginView />)
    expect(screen.getByTestId('frame').textContent).toBe('work:4')
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/plugins/p/watch'))
    window.dispatchEvent(new Event('pagehide'))
    expect(post).toHaveBeenCalledWith('/api/plugins/p/unwatch')
    post.mockClear()
    unmount()
    expect(post).toHaveBeenCalledWith('/api/plugins/p/unwatch')
  })

  it('treats a session that is gone as on its own', () => {
    open('gone', plugin({ work: { holderSessionId: 'gone', baseVersion: 2 } }))
    render(<PluginView />)
    expect(screen.getByTestId('frame').textContent).toBe('version:4')
    expect(post).not.toHaveBeenCalledWith('/api/plugins/p/watch')
  })

  it('says "Nothing saved yet" for a plugin with no version and no work folder', () => {
    open(null, plugin({ currentVersion: null }))
    render(<PluginView />)
    expect(screen.getByText('Nothing saved yet')).toBeTruthy()
    expect(screen.queryByTestId('frame')).toBeNull()
  })

  it('offers Release when another session holds the work folder', async () => {
    open(null, plugin({ work: { holderSessionId: 's9', baseVersion: 2 } }))
    render(<PluginView />)
    await userEvent.click(screen.getByRole('button', { name: 'Release' }))
    expect(post).toHaveBeenCalledWith('/api/plugins/p/release', undefined)
  })

  it('posts the chosen action from the Abilities menu, and marks changes seen', async () => {
    open(null, plugin({ abilitiesChanged: true }))
    render(<PluginView />)
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    expect(post).toHaveBeenCalledWith('/api/plugins/p/seen', undefined)
    await userEvent.selectOptions(screen.getByLabelText('files.read'), 'block')
    expect(post).toHaveBeenCalledWith('/api/plugins/p/gates', { ability: 'files.read', action: 'block' })
  })

  it("lists the work folder's abilities beside the holder, so a draft's can be seen and changed", async () => {
    open('s1', plugin({ currentVersion: null, abilities: [], gates: { 'files.read': 'allow' }, work: { holderSessionId: 's1', baseVersion: null } }), {
      sessions: { s1: { id: 's1' } as never },
    })
    render(<PluginView />)
    act(() => frame.props?.onManifest?.(['files.read', 'data']))
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    expect((screen.getByLabelText('files.read') as HTMLSelectElement).value).toBe('allow')
    expect((screen.getByLabelText('data') as HTMLSelectElement).value).toBe('allow') // its default before the first save
    await userEvent.selectOptions(screen.getByLabelText('data'), 'block')
    expect(post).toHaveBeenCalledWith('/api/plugins/p/gates', { ability: 'data', action: 'block' })
  })

  it("shows a work-only ability with no setting yet as ask after the first save", async () => {
    open('s1', plugin({ abilities: ['data'], gates: { data: 'allow' }, work: { holderSessionId: 's1', baseVersion: 2 } }), {
      sessions: { s1: { id: 's1' } as never },
    })
    render(<PluginView />)
    act(() => frame.props?.onManifest?.(['data', 'files.read']))
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    expect((screen.getByLabelText('files.read') as HTMLSelectElement).value).toBe('ask')
  })

  it("does not list the work folder's abilities when the plugin is on its own", async () => {
    open(null, plugin({ abilities: ['data'], work: { holderSessionId: 's1', baseVersion: 2 } }))
    render(<PluginView />)
    act(() => frame.props?.onManifest?.(['data', 'files.read']))
    await userEvent.click(screen.getByRole('button', { name: 'Abilities' }))
    expect(screen.queryByLabelText('files.read')).toBeNull()
  })

  it('rolls back to a chosen version', async () => {
    open(null, plugin())
    render(<PluginView />)
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Roll back to 1' }))
    expect(post).toHaveBeenCalledWith('/api/plugins/p/rollback', { version: 1 })
  })

  it("shows this plugin's asks in the strip", () => {
    open(null, plugin(), { pluginAsks: [ask, { ...ask, id: 'k2', pluginId: 'other' }] })
    render(<PluginView />)
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1)
  })
})
