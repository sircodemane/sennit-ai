import { useEffect } from 'react'
import { ACCENTS } from '../../shared/types.ts'
import type { Appearance } from '../../shared/types.ts'
import { useSennit } from './store.ts'

export const APPEARANCE_KEY = 'sennit.appearance'

const THEMES = ['system', 'light', 'dark']

function defaultStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** The appearance kept from the last visit, or null when there is none, it is not valid, or storage is blocked. */
export function storedAppearance(storage: Storage | null = defaultStorage()): Appearance | null {
  try {
    const raw = storage?.getItem(APPEARANCE_KEY)
    if (!raw) return null
    const a = JSON.parse(raw) as Partial<Appearance> | null
    if (a && THEMES.includes(a.theme as string) && (ACCENTS as readonly string[]).includes(a.accent as string)) return { theme: a.theme!, accent: a.accent! }
  } catch {
    // unreadable: treat as nothing stored
  }
  return null
}

/** Put the choice on <html> (System has no data-theme, so the media query decides) and remember it for the next load. */
export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement, storage: Storage | null = defaultStorage()): void {
  if (a.theme === 'system') delete root.dataset.theme
  else root.dataset.theme = a.theme
  root.dataset.accent = a.accent
  try {
    storage?.setItem(APPEARANCE_KEY, JSON.stringify(a))
  } catch {
    // blocked storage: the choice still applies for this visit
  }
}

/** Apply the server's appearance whenever it changes; it wins over the value kept in localStorage. */
export function useAppearance(): void {
  const appearance = useSennit((s) => s.settings?.appearance)
  const theme = appearance?.theme
  const accent = appearance?.accent
  useEffect(() => {
    if (theme && accent) applyAppearance({ theme, accent })
  }, [theme, accent])
}
