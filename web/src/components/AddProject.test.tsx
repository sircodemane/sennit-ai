// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, get, post } from '../api.ts'
import { AddProject } from './AddProject.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue({})
  mockGet.mockReset()
  mockGet.mockResolvedValue({ available: true })
})
afterEach(cleanup)

const box = () => screen.getByRole('textbox', { name: 'Project folder' }) as HTMLInputElement

async function openForm() {
  render(<AddProject />)
  await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
}

describe('AddProject Browse…', () => {
  it('shows Browse… when a folder dialog is available', async () => {
    await openForm()
    expect(mockGet).toHaveBeenCalledWith('/api/pick-folder')
    expect(await screen.findByRole('button', { name: 'Browse…' })).toBeTruthy()
  })

  it('hides Browse… when no folder dialog is available, or the check fails', async () => {
    mockGet.mockResolvedValueOnce({ available: false })
    await openForm()
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'Browse…' })).toBeNull()
    cleanup()
    mockGet.mockRejectedValueOnce(new Error('offline'))
    await openForm()
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'Browse…' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('fills the box with the picked folder, starting from the typed one, without adding', async () => {
    mockPost.mockResolvedValueOnce({ path: 'D:\\new' })
    await openForm()
    await userEvent.type(box(), 'D:\\old')
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    expect(mockPost).toHaveBeenCalledWith('/api/pick-folder', { start: 'D:\\old' })
    await vi.waitFor(() => expect(box().value).toBe('D:\\new'))
    expect(mockPost).not.toHaveBeenCalledWith('/api/projects', expect.anything())
  })

  it('an empty box sends no start folder', async () => {
    mockPost.mockResolvedValueOnce({ cancelled: true })
    await openForm()
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    expect(mockPost).toHaveBeenCalledWith('/api/pick-folder', {})
  })

  it('a cancel leaves the box as typed', async () => {
    mockPost.mockResolvedValueOnce({ cancelled: true })
    await openForm()
    await userEvent.type(box(), 'D:\\old')
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Browse…' }).hasAttribute('disabled')).toBe(false))
    expect(box().value).toBe('D:\\old')
  })

  it('a failed pick shows the error and leaves the box', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(409, 'A folder dialog is already open.'))
    await openForm()
    await userEvent.type(box(), 'D:\\old')
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    expect((await screen.findByRole('alert')).textContent).toBe('A folder dialog is already open.')
    expect(box().value).toBe('D:\\old')
  })

  it('a pick that lands after the form was cancelled does not fill the reopened form', async () => {
    let finish!: (v: unknown) => void
    mockPost.mockReturnValueOnce(new Promise((r) => { finish = r }))
    await openForm()
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
    finish({ path: 'D:/late' })
    await new Promise((r) => setTimeout(r, 0))
    expect(box().value).toBe('')
  })

  it('Cancel while the dialog is open asks the server to close it', async () => {
    mockPost.mockImplementation((route) => (route === '/api/pick-folder' ? new Promise(() => {}) : Promise.resolve({})))
    await openForm()
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mockPost).toHaveBeenCalledWith('/api/pick-folder/close')
  })

  it('Add while the dialog is open closes it too', async () => {
    mockPost.mockImplementation((route) => (route === '/api/pick-folder' ? new Promise(() => {}) : Promise.resolve({})))
    await openForm()
    await userEvent.type(box(), 'D:\\x')
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    await vi.waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/pick-folder/close'))
  })

  it('Cancel with no dialog open sends no close', async () => {
    await openForm()
    await screen.findByRole('button', { name: 'Browse…' })
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('the pick the close ended shows no error, and the reopened form can browse again', async () => {
    let end!: (v: unknown) => void
    mockPost.mockImplementation((route) => {
      if (route === '/api/pick-folder/close') {
        end({ cancelled: true })
        return Promise.resolve({})
      }
      return new Promise((r) => { end = r })
    })
    await openForm()
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
    const browse = await screen.findByRole('button', { name: 'Browse…' })
    await vi.waitFor(() => expect(browse.hasAttribute('disabled')).toBe(false))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Browse… is disabled while the dialog is open', async () => {
    let finish!: (v: unknown) => void
    mockPost.mockReturnValueOnce(new Promise((r) => { finish = r }))
    await openForm()
    const browse = await screen.findByRole('button', { name: 'Browse…' })
    await userEvent.click(browse)
    expect(browse.hasAttribute('disabled')).toBe(true)
    finish({ cancelled: true })
    await vi.waitFor(() => expect(browse.hasAttribute('disabled')).toBe(false))
  })
})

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
