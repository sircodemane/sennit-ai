// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, post } from '../api.ts'
import { AddProject } from './AddProject.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), post: vi.fn() }))
const mockPost = vi.mocked(post)

beforeEach(() => mockPost.mockReset())
afterEach(cleanup)

describe('AddProject', () => {
  it('posts the path and closes the field', async () => {
    mockPost.mockResolvedValue({})
    render(<AddProject />)
    await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Project folder' }), '/code/x{Enter}')
    expect(mockPost).toHaveBeenCalledWith('/api/projects', { path: '/code/x' })
    expect(screen.queryByRole('textbox', { name: 'Project folder' })).toBeNull()
  })

  it('shows the server error inline and keeps the field', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(400, 'Not a folder: /nope'))
    render(<AddProject />)
    await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Project folder' }), '/nope{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('Not a folder: /nope')
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('textbox', { name: 'Project folder' })).toBeTruthy()
  })
})
