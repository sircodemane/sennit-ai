// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeBox } from './CodeBox.tsx'

const writeText = vi.fn<(text: string) => Promise<void>>()
const setClipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
const setExecCommand = (value: unknown) => Object.defineProperty(document, 'execCommand', { value, configurable: true })

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  setClipboard({ writeText })
  setExecCommand(undefined)
})
afterEach(() => {
  cleanup()
  setClipboard(undefined)
  setExecCommand(undefined)
})

const copy = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  })
}

describe('CodeBox', () => {
  it('copies its whole text and says so in place', async () => {
    render(<CodeBox text={'line 1\nline 2'}><pre>line 1</pre></CodeBox>)
    expect(screen.getByText('line 1')).toBeTruthy()
    await copy()
    expect(writeText).toHaveBeenCalledWith('line 1\nline 2')
    expect(screen.getByRole('button').textContent).toBe('Copied')
  })

  it('reads text given as a function when Copy is clicked, not before', async () => {
    let text = 'before'
    render(<CodeBox text={() => text}><pre>x</pre></CodeBox>)
    text = 'after'
    await copy()
    expect(writeText).toHaveBeenCalledWith('after')
  })

  it('falls back to a hidden textarea where the clipboard API is missing', async () => {
    setClipboard(undefined)
    const execCommand = vi.fn(() => true)
    setExecCommand(execCommand)
    render(<CodeBox text="plain http"><pre>plain http</pre></CodeBox>)
    await copy()
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByRole('button').textContent).toBe('Copied')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it("says it couldn't copy when the clipboard refuses and the fallback fails", async () => {
    writeText.mockRejectedValue(new Error('denied'))
    setExecCommand(vi.fn(() => false))
    render(<CodeBox text="x"><pre>x</pre></CodeBox>)
    await copy()
    expect(screen.getByRole('button').textContent).toBe("Couldn't copy")
  })

  it('goes back to Copy after a moment', async () => {
    vi.useFakeTimers()
    try {
      render(<CodeBox text="x"><pre>x</pre></CodeBox>)
      await copy()
      expect(screen.getByRole('button').textContent).toBe('Copied')
      act(() => vi.advanceTimersByTime(2000))
      expect(screen.getByRole('button').textContent).toBe('Copy')
    } finally {
      vi.useRealTimers()
    }
  })
})
