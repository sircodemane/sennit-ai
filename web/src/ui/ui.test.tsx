// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { StatusDot } from '../components/StatusDot.tsx'
import { Badge } from './Badge.tsx'
import { Button } from './Button.tsx'

afterEach(cleanup)

describe('shared UI pieces', () => {
  it('Badge shows its count and nothing for zero', () => {
    const { container, rerender } = render(<Badge count={2} />)
    expect(screen.getByText('2')).toBeTruthy()
    rerender(<Badge count={0} />)
    expect(container.textContent).toBe('')
  })
  it('StatusDot keeps its meaning as an accessible name', () => {
    render(<StatusDot state="needs_you" />)
    expect(screen.getByRole('img', { name: 'needs you' })).toBeTruthy()
  })
  it('Button defaults to type="button"', () => {
    render(<Button>Go</Button>)
    expect(screen.getByRole('button', { name: 'Go' }).getAttribute('type')).toBe('button')
  })
  it('Button variant="outline" gets the outline class', () => {
    render(<Button variant="outline">Go</Button>)
    expect(screen.getByRole('button', { name: 'Go' }).classList.contains('outline')).toBe(true)
  })
})
