// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../../../../shared/types.ts'
import { ApiError, post } from '../../api.ts'
import { featureView } from '../../test/features.ts'
import { initialState, useSennit } from '../../store.ts'
import { NewFeatureForm } from './NewFeatureForm.tsx'

vi.mock('../../api.ts', async (orig) => ({ ...(await orig<typeof import('../../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)
const proj: ProjectInfo = { id: 'p1', name: 'alpha', path: '/alpha' }

beforeEach(() => {
  mockPost.mockReset()
  useSennit.setState({ ...initialState, projects: [proj] })
})
afterEach(cleanup)

describe('NewFeatureForm', () => {
  it('cannot start without a title', async () => {
    render(<NewFeatureForm project={proj} onDone={() => undefined} />)
    const start = screen.getByRole('button', { name: 'Start' })
    expect((start as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Title'), '   ')
    expect((start as HTMLButtonElement).disabled).toBe(true)
  })

  it('posts the title and request, then selects the returned feature', async () => {
    const onDone = vi.fn()
    mockPost.mockResolvedValue(featureView({ id: 'f9' }))
    render(<NewFeatureForm project={proj} onDone={onDone} />)
    await userEvent.type(screen.getByLabelText('Title'), 'Export CSV')
    await userEvent.type(screen.getByLabelText('What do you want?'), 'From JIRA-12')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(mockPost).toHaveBeenCalledWith('/api/projects/p1/features', { title: 'Export CSV', start: 'From JIRA-12' })
    expect(useSennit.getState().selectedFeatureId).toBe('f9')
    expect(useSennit.getState().features.f9).toBeTruthy()
    expect(onDone).toHaveBeenCalled()
  })

  it('omits a blank start text', async () => {
    mockPost.mockResolvedValue(featureView())
    render(<NewFeatureForm project={proj} onDone={() => undefined} />)
    await userEvent.type(screen.getByLabelText('Title'), 'Export CSV')
    await userEvent.type(screen.getByLabelText('What do you want?'), '  ')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(mockPost).toHaveBeenCalledWith('/api/projects/p1/features', { title: 'Export CSV' })
  })

  it('shows a server error and keeps the text', async () => {
    const onDone = vi.fn()
    mockPost.mockRejectedValue(new ApiError(400, 'No such folder'))
    render(<NewFeatureForm project={proj} onDone={onDone} />)
    await userEvent.type(screen.getByLabelText('Title'), 'Export CSV')
    await userEvent.type(screen.getByLabelText('What do you want?'), 'From JIRA-12')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No such folder')
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Export CSV')
    expect((screen.getByLabelText('What do you want?') as HTMLTextAreaElement).value).toBe('From JIRA-12')
    expect(onDone).not.toHaveBeenCalled()
  })
})
