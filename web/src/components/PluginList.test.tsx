// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginSummary } from '../../../shared/plugins.ts'
import { initialState, useSennit } from '../store.ts'
import { PluginList } from './PluginList.tsx'

const actions = vi.hoisted(() => ({ openPluginOnItsOwn: vi.fn(), newPlugin: vi.fn(() => Promise.resolve()), currentProjectId: () => 'p1' }))
vi.mock('../pluginActions.ts', () => actions)

const plugin = (id: string, name: string, over: Partial<PluginSummary> = {}): PluginSummary => ({
  id, name, description: '', currentVersion: 1, abilities: [], commands: [], gates: {}, abilitiesChanged: false, work: null, updatedAt: 't', ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  useSennit.setState({ ...initialState, projects: [{ id: 'p1', name: 'One', path: '/one' }], plugins: { a: plugin('a', 'Diff viewer', { abilitiesChanged: true }), b: plugin('b', 'Notes') } })
})
afterEach(cleanup)

describe('PluginList', () => {
  it('lists plugins and marks the ones whose abilities changed', () => {
    render(<PluginList />)
    expect(screen.getByRole('heading', { name: 'Plugins' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Diff viewer/ })).toBeTruthy()
    expect(screen.getAllByLabelText('Abilities changed')).toHaveLength(1)
  })

  it('opens a plugin on its own when its row is clicked', async () => {
    render(<PluginList />)
    await userEvent.click(screen.getByRole('button', { name: /Notes/ }))
    expect(actions.openPluginOnItsOwn).toHaveBeenCalledWith('b')
  })

  it('+ New plugin asks for a name and creates it', async () => {
    render(<PluginList />)
    await userEvent.click(screen.getByRole('button', { name: /New plugin/ }))
    await userEvent.type(screen.getByLabelText('Plugin name'), 'Timer{Enter}')
    expect(actions.newPlugin).toHaveBeenCalledWith('Timer', 'p1')
  })
})
