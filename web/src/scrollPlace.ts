import type { VirtualItem } from '@tanstack/react-virtual'
import { useSennit } from './store.ts'

type Key = VirtualItem['key']

/**
 * Where a session's conversation was scrolled to, so switching sessions or opening Settings brings you back to it.
 * In memory only: lost on reload. `stuck` means it was following the latest; otherwise `key` and `offset` name the
 * first row showing and how far into it the view started. `sizes` are the rows' measured heights, so the virtualised
 * list lays out the same on return instead of from its 48 px estimates.
 */
export type ScrollPlace = { stuck: boolean; key?: Key; offset?: number; sizes?: VirtualItem[] }

const places = new Map<string, ScrollPlace>()

export const getScrollPlace = (sessionId: string): ScrollPlace | undefined => places.get(sessionId)

export function saveScrollPlace(sessionId: string, patch: Partial<ScrollPlace>): void {
  places.set(sessionId, { stuck: true, ...places.get(sessionId), ...patch })
}

/** For tests: forget every session's place. */
export const resetScrollPlaces = (): void => places.clear()

// A removed session's place goes with it.
useSennit.subscribe((s) => {
  for (const id of places.keys()) if (!(id in s.sessions)) places.delete(id)
})

/** The first row still showing at `scrollTop`, and how far into it the view starts. */
export function anchorAt(rows: readonly { key: Key; start: number; end: number }[], scrollTop: number): { key: Key; offset: number } | undefined {
  const row = rows.find((r) => r.end > scrollTop)
  return row && row.start <= scrollTop + 1 ? { key: row.key, offset: Math.max(0, scrollTop - row.start) } : undefined
}
