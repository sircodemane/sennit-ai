// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '../../../shared/types.ts'
import * as api from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { PluginFrame } from './PluginFrame.tsx'

const files = {
  manifest: { name: 'Diff viewer', description: '', abilities: [] },
  files: [{ path: 'index.html', base64: btoa('<html><body><script src="app.js"></script></body></html>') }, { path: 'app.js', base64: btoa('1') }],
  version: 1,
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:fake/1')
  URL.revokeObjectURL = vi.fn()
  useSennit.setState({
    ...initialState,
    projects: [{ id: 'p1', name: 'One', path: '/one' }],
    settings: { appearance: { theme: 'light', accent: 'lagoon' } } as Settings,
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PluginFrame', () => {
  it('renders the plugin in a frame sandboxed to scripts only', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(files)
    render(<PluginFrame pluginId="plug" projectId="p1" source="version" revision={0} />)
    const frame = await screen.findByTitle('Diff viewer')
    expect(get).toHaveBeenCalledWith('/api/plugins/plug/files?source=version')
    expect(frame.tagName).toBe('IFRAME')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('Content-Security-Policy')
  })

  it('fetches the work folder and refetches on a new revision, revoking the old files', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(files)
    const { rerender } = render(<PluginFrame pluginId="plug" projectId="p1" source="work" revision={1} />)
    await screen.findByTitle('Diff viewer')
    expect(get).toHaveBeenCalledWith('/api/plugins/plug/files?source=work')
    rerender(<PluginFrame pluginId="plug" projectId="p1" source="work" revision={2} />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(URL.revokeObjectURL).toHaveBeenCalled()
  })

  it('shows the problems of a broken work folder', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new api.ApiError(409, 'The work folder is not valid.', { error: 'The work folder is not valid.', problems: ['index.html is missing'] }))
    render(<PluginFrame pluginId="plug" projectId="p1" source="work" revision={0} />)
    expect(await screen.findByText('index.html is missing')).toBeTruthy()
    expect(screen.getByText('The work folder is not valid.')).toBeTruthy()
  })

  it('sends the theme again when the theme changes', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(files)
    render(<PluginFrame pluginId="plug" projectId="p1" source="version" revision={0} />)
    const frame = (await screen.findByTitle('Diff viewer')) as HTMLIFrameElement
    const send = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    act(() => useSennit.setState({ settings: { appearance: { theme: 'dark', accent: 'lagoon' } } as Settings }))
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ sennit: expect.any(String), theme: expect.any(Object) }), '*'))
  })
})
