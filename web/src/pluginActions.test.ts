// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginSummary } from '../../shared/plugins.ts'
import type { SessionSummary } from '../../shared/types.ts'
import { post } from './api.ts'
import { closePlugin, editWithAgent, newPlugin, openPluginBeside, openPluginOnItsOwn } from './pluginActions.ts'
import { selectSession } from './sessionActions.ts'
import { initialState, useSennit } from './store.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(() => Promise.resolve([])), post: vi.fn() }))
const mockPost = vi.mocked(post)

const session = (id: string, projectId = 'p1'): SessionSummary => ({
  id, projectId, title: id, cwd: '/x', model: 'm', permissionMode: 'default',
  createdAt: 't', lastActiveAt: 't', state: 'idle', openDecisions: 0, liveTasks: [],
})
const plugin = (id: string, name = id): PluginSummary => ({
  id, name, description: '', currentVersion: null, abilities: [], commands: [], gates: {}, abilitiesChanged: false, work: null, updatedAt: 't',
})
const projects = [{ id: 'p0', name: 'Zero', path: '/zero' }, { id: 'p1', name: 'One', path: '/one' }]

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue(undefined)
  useSennit.setState({ ...initialState, projects, sessions: { s1: session('s1'), s2: session('s2') }, plugins: { a: plugin('a', 'Diff viewer') } })
})

describe('opening a plugin', () => {
  it('on its own uses the selected session project and clears the selection', () => {
    useSennit.setState({ selectedSessionId: 's1' })
    openPluginOnItsOwn('a')
    const s = useSennit.getState()
    expect(s.openPlugin).toEqual({ pluginId: 'a', projectId: 'p1', besideSessionId: null })
    expect(s.selectedSessionId).toBeNull()
    expect(s.selectedFeatureId).toBeNull()
  })

  it('on its own falls back to the first project', () => {
    openPluginOnItsOwn('a')
    expect(useSennit.getState().openPlugin?.projectId).toBe('p0')
  })

  it('beside keeps the session selected', () => {
    openPluginBeside('a', 's1')
    const s = useSennit.getState()
    expect(s.openPlugin).toEqual({ pluginId: 'a', projectId: 'p1', besideSessionId: 's1' })
    expect(s.selectedSessionId).toBe('s1')
  })

  it('closePlugin clears it', () => {
    openPluginBeside('a', 's1')
    closePlugin()
    expect(useSennit.getState().openPlugin).toBeNull()
  })

  it('selecting a session closes a plugin on its own and one beside another session, not one beside that session', () => {
    openPluginOnItsOwn('a')
    selectSession('s1')
    expect(useSennit.getState().openPlugin).toBeNull()
    openPluginBeside('a', 's1')
    selectSession('s1')
    expect(useSennit.getState().openPlugin?.besideSessionId).toBe('s1')
    selectSession('s2')
    expect(useSennit.getState().openPlugin).toBeNull()
  })
})

describe('newPlugin and editWithAgent', () => {
  it('newPlugin posts the plugin, then the session with the project defaults, then opens beside it', async () => {
    useSennit.setState({ settings: { defaults: { p1: { model: 'opus', effort: 'high', permissionMode: 'acceptEdits' } } } as never })
    mockPost.mockResolvedValueOnce(plugin('new1', 'Notes')).mockResolvedValueOnce(session('s9'))
    await newPlugin('Notes', 'p1')
    expect(mockPost.mock.calls[0]).toEqual(['/api/plugins', { name: 'Notes', description: '' }])
    expect(mockPost.mock.calls[1]).toEqual(['/api/sessions', {
      projectId: 'p1', cwd: '/one', model: 'opus', effort: 'high', permissionMode: 'acceptEdits',
      prompt: 'Build a live plugin called "Notes" (id new1). Call edit_plugin with that id first, then ask me what it should do.',
    }])
    const s = useSennit.getState()
    expect(s.openPlugin).toEqual({ pluginId: 'new1', projectId: 'p1', besideSessionId: 's9' })
    expect(s.selectedSessionId).toBe('s9')
  })

  it('editWithAgent starts a session in the open project and opens beside it', async () => {
    useSennit.setState({ selectedSessionId: 's1' })
    mockPost.mockResolvedValueOnce(session('s8'))
    await editWithAgent('a')
    expect(mockPost.mock.calls[0]?.[0]).toBe('/api/sessions')
    expect(mockPost.mock.calls[0]?.[1]).toMatchObject({
      projectId: 'p1', prompt: 'Change the live plugin "Diff viewer" (id a). Call edit_plugin first, then ask me what to change.',
    })
    expect(useSennit.getState().openPlugin).toEqual({ pluginId: 'a', projectId: 'p1', besideSessionId: 's8' })
  })

  it('editWithAgent opens the session holding the plugin beside it, starting no new session', async () => {
    useSennit.setState({ plugins: { a: { ...plugin('a', 'Diff viewer'), work: { holderSessionId: 's2', baseVersion: 1 } } } })
    await editWithAgent('a')
    expect(mockPost).not.toHaveBeenCalledWith('/api/sessions', expect.anything())
    const s = useSennit.getState()
    expect(s.openPlugin).toEqual({ pluginId: 'a', projectId: 'p1', besideSessionId: 's2' })
    expect(s.selectedSessionId).toBe('s2')
  })

  it('editWithAgent starts a new session when the holding session is gone', async () => {
    useSennit.setState({ selectedSessionId: 's1', plugins: { a: { ...plugin('a', 'Diff viewer'), work: { holderSessionId: 'gone', baseVersion: 1 } } } })
    mockPost.mockResolvedValueOnce(session('s8'))
    await editWithAgent('a')
    expect(mockPost.mock.calls[0]?.[0]).toBe('/api/sessions')
    expect(useSennit.getState().openPlugin).toEqual({ pluginId: 'a', projectId: 'p1', besideSessionId: 's8' })
  })
})
