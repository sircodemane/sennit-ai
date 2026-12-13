// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { APPEARANCE_KEY, applyAppearance, storedAppearance } from './theme.ts'

let root: HTMLElement
beforeEach(() => {
  root = document.createElement('html')
  localStorage.clear()
})

describe('appearance', () => {
  it('sets data-theme and data-accent, and stores the choice', () => {
    applyAppearance({ theme: 'dark', accent: 'iris' }, root, localStorage)
    expect(root.dataset.theme).toBe('dark')
    expect(root.dataset.accent).toBe('iris')
    expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toEqual({ theme: 'dark', accent: 'iris' })
  })
  it('System removes data-theme so the media query decides', () => {
    root.dataset.theme = 'dark'
    applyAppearance({ theme: 'system', accent: 'lagoon' }, root, localStorage)
    expect(root.dataset.theme).toBeUndefined()
  })
  it('ignores a stored value that is not valid', () => {
    localStorage.setItem(APPEARANCE_KEY, '{nope')
    expect(storedAppearance(localStorage)).toBeNull()
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ theme: 'sepia', accent: 'lagoon' }))
    expect(storedAppearance(localStorage)).toBeNull()
  })
  it('keeps a stored Moss, Brick or Blossom accent', () => {
    for (const accent of ['moss', 'brick', 'blossom'] as const) {
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ theme: 'dark', accent }))
      expect(storedAppearance(localStorage)).toEqual({ theme: 'dark', accent })
    }
  })
  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } } as unknown as Storage
    expect(storedAppearance(broken)).toBeNull()
    expect(() => applyAppearance({ theme: 'light', accent: 'marigold' }, root, broken)).not.toThrow()
    expect(root.dataset.accent).toBe('marigold')
  })
})
