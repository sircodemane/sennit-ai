import { useSyncExternalStore } from 'react'

const MINUTE_MS = 60_000

/** One shared timer for everything that shows a relative time. */
let now = Date.now()
let tick: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

const subscribe = (l: () => void): (() => void) => {
  if (listeners.size === 0) {
    now = Date.now()
    tick = setInterval(() => {
      now = Date.now()
      for (const c of [...listeners]) c()
    }, MINUTE_MS)
  }
  listeners.add(l)
  return () => {
    listeners.delete(l)
    if (listeners.size === 0) clearInterval(tick)
  }
}

/** The current time in ms, refreshed once a minute. */
export const useMinuteClock = (): number => useSyncExternalStore(subscribe, () => now)
