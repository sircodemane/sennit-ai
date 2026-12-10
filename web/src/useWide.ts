import { useEffect, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/** The session view's width (px) from which the subagent panel sits beside the chat. */
export const WIDE_MIN_PX = 1000

/** The session rail's and Needs you's widths (px). These must match `--rail-width` and `--inbox-width` in styles/tokens.css. */
export const RAIL_WIDTH_PX = 264
export const INBOX_WIDTH_PX = 316

/** The window width (px) from which the session view reaches WIDE_MIN_PX beside the rail and Needs you (the grid has no gaps). */
export const PANEL_WIDE_WINDOW_PX = WIDE_MIN_PX + RAIL_WIDTH_PX + INBOX_WIDTH_PX
/** The window width (px) from which an agent opens in the panel in place of Needs you, rather than inline. */
export const PANEL_MIDDLE_MIN_PX = 1100

/**
 * Where an agent's work shows: beside the chat with Needs you kept ('wide'), beside the chat in Needs you's place
 * ('middle'), or inline in the chat ('inline').
 */
export type PanelMode = 'wide' | 'middle' | 'inline'

/** The panel mode for a window this wide. */
export function panelModeFor(windowWidth: number): PanelMode {
  if (windowWidth >= PANEL_WIDE_WINDOW_PX) return 'wide'
  if (windowWidth >= PANEL_MIDDLE_MIN_PX) return 'middle'
  return 'inline'
}

const WIDE_WINDOW_QUERY = `(min-width: ${PANEL_WIDE_WINDOW_PX}px)`
const MIDDLE_WINDOW_QUERY = `(min-width: ${PANEL_MIDDLE_MIN_PX}px)`

/** The window's width queries, or null without matchMedia (jsdom). */
function windowQueries(): { wide: MediaQueryList; middle: MediaQueryList } | null {
  if (typeof window.matchMedia !== 'function') return null
  return { wide: window.matchMedia(WIDE_WINDOW_QUERY), middle: window.matchMedia(MIDDLE_WINDOW_QUERY) }
}

const modeOf = (q: { wide: MediaQueryList; middle: MediaQueryList } | null): PanelMode =>
  q?.wide.matches ? 'wide' : q?.middle.matches ? 'middle' : 'inline'

/**
 * The panel mode for the WINDOW's width, kept up to date as it resizes. It never measures the session view: collapsing
 * Needs you widens the view, which would flip the mode and bring Needs you back in a loop. 'inline' without matchMedia.
 */
export function usePanelMode(): PanelMode {
  const [mode, setMode] = useState<PanelMode>(() => modeOf(windowQueries()))
  useEffect(() => {
    const q = windowQueries()
    if (!q) return
    const update = () => setMode(modeOf(q))
    update() // the window may have resized between the first render and this effect
    q.wide.addEventListener('change', update)
    q.middle.addEventListener('change', update)
    return () => {
      q.wide.removeEventListener('change', update)
      q.middle.removeEventListener('change', update)
    }
  }, [])
  return mode
}

/** Whether the element is at least `min` px wide, kept up to date as it resizes. False without ResizeObserver (jsdom). */
export function useWide(ref: RefObject<HTMLElement | null>, min: number): boolean {
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const check = () => setWide(el.getBoundingClientRect().width >= min)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, min])
  return wide
}
