// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown.tsx'

const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
  cleanup()
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
})

describe('Markdown code blocks', () => {
  it('copy the plain text of a highlighted fence, without its markup or closing newline', async () => {
    render(<Markdown text={'Run:\n\n```ts\nconst a: number = 1 // one\nconsole.log(a)\n```\n'} />)
    expect(document.querySelector('pre span')).toBeTruthy() // highlighted into spans
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    })
    expect(writeText).toHaveBeenCalledWith('const a: number = 1 // one\nconsole.log(a)')
  })

  it('give inline code no Copy button', () => {
    render(<Markdown text="Use `npm test` here." />)
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
  })
})
