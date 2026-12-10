// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INBOX_WIDTH_PX, PANEL_WIDE_WINDOW_PX, RAIL_WIDTH_PX, panelModeFor, usePanelMode } from './useWide.ts'

/**
 * The text of styles/tokens.css. Node's modules are imported by a non-literal name so the web project, which has no
 * Node types, still typechecks. The path is built from this file's own path: under jsdom, `new URL` is jsdom's, which
 * Node's fs and url modules reject.
 */
async function readTokensCss(): Promise<string> {
  const [fsName, urlName] = ['node:fs/promises', 'node:url']
  const { readFile } = (await import(/* @vite-ignore */ fsName)) as { readFile(path: string, encoding: 'utf8'): Promise<string> }
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlName)) as { fileURLToPath(url: string): string }
  return readFile(fileURLToPath(import.meta.url).replace(/useWide\.test\.ts$/, 'styles/tokens.css'), 'utf8')
}

describe('panelModeFor', () => {
  it('picks the panel mode from the window width', () => {
    expect(panelModeFor(1580)).toBe('wide')
    expect(panelModeFor(1579)).toBe('middle')
    expect(panelModeFor(1100)).toBe('middle')
    expect(panelModeFor(1099)).toBe('inline')
    expect(panelModeFor(860)).toBe('inline')
    expect(PANEL_WIDE_WINDOW_PX).toBe(1580)
  })

  it('uses the same rail and Needs you widths as the stylesheet', async () => {
    const tokensCss = await readTokensCss()
    expect(tokensCss).toContain(`--rail-width: ${RAIL_WIDTH_PX}px;`)
    expect(tokensCss).toContain(`--inbox-width: ${INBOX_WIDTH_PX}px;`)
  })
})

/** A matchMedia stand-in for a window of `width` px; `resize` changes the width and fires each query's change event. */
function stubWindowWidth(width: number) {
  const queries: { min: number; mql: { matches: boolean }; listeners: Set<(e: { matches: boolean }) => void> }[] = []
  const matchMedia = (query: string) => {
    const min = Number(/\(min-width: (\d+)px\)/.exec(query)?.[1])
    const listeners = new Set<(e: { matches: boolean }) => void>()
    const mql = {
      media: query,
      matches: width >= min,
      addEventListener: (_: 'change', fn: (e: { matches: boolean }) => void) => listeners.add(fn),
      removeEventListener: (_: 'change', fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
    }
    queries.push({ min, mql, listeners })
    return mql
  }
  vi.stubGlobal('matchMedia', matchMedia)
  return {
    queries,
    resize(next: number) {
      width = next
      for (const q of queries) {
        const matches = width >= q.min
        if (matches === q.mql.matches) continue
        q.mql.matches = matches
        for (const fn of q.listeners) fn({ matches })
      }
    },
  }
}

describe('usePanelMode', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it("is 'inline' without matchMedia", () => {
    vi.stubGlobal('matchMedia', undefined)
    const { result } = renderHook(() => usePanelMode())
    expect(result.current).toBe('inline')
  })

  it('follows the window width as it changes', () => {
    const win = stubWindowWidth(1280)
    const { result } = renderHook(() => usePanelMode())
    expect(result.current).toBe('middle')
    act(() => win.resize(1600))
    expect(result.current).toBe('wide')
    act(() => win.resize(900))
    expect(result.current).toBe('inline')
  })

  it('stops listening when unmounted', () => {
    const win = stubWindowWidth(1280)
    const { unmount } = renderHook(() => usePanelMode())
    unmount()
    expect(win.queries.every((q) => q.listeners.size === 0)).toBe(true)
  })
})
