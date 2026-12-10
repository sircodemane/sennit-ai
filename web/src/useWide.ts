import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/** The session view's width (px) from which the subagent panel sits beside the chat. */
export const WIDE_MIN_PX = 1000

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
