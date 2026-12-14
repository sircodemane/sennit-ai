// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginAsk } from '../../../shared/plugins.ts'
import * as api from '../api.ts'
import { PluginAskCard } from './PluginAskCard.tsx'

const ask: PluginAsk = { id: 'k1', pluginId: 'p', pluginName: 'Diff viewer', ability: 'files.read', what: 'read src/app.ts', detail: null, allowAlways: true, createdAt: 't' }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PluginAskCard', () => {
  it('reads "<name> wants to <what>"', () => {
    render(<PluginAskCard ask={ask} />)
    expect(screen.getByText(/Diff viewer wants to read src\/app\.ts/)).toBeTruthy()
  })

  it.each([
    ['Allow once', { allow: true, always: false }],
    ['Always allow', { allow: true, always: true }],
    ['Deny', { allow: false, always: false }],
  ])('%s posts the answer', async (label, body) => {
    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
    render(<PluginAskCard ask={ask} />)
    await userEvent.click(screen.getByRole('button', { name: label }))
    expect(post).toHaveBeenCalledWith('/api/plugin-asks/k1/answer', body)
  })

  it('opens the plugin from its title when asked to', async () => {
    const onOpen = vi.fn()
    render(<PluginAskCard ask={ask} onOpen={onOpen} />)
    await userEvent.click(screen.getByRole('button', { name: 'Diff viewer' }))
    expect(onOpen).toHaveBeenCalled()
  })
})
