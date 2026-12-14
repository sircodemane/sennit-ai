import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import styles from './CodeBox.module.css'

type CopyState = 'idle' | 'copied' | 'failed'
const LABEL: Record<CopyState, string> = { idle: 'Copy', copied: 'Copied', failed: "Couldn't copy" }
const RESET_MS = 1500

/**
 * Puts text on the clipboard. The clipboard API exists only in a secure context (localhost, 127.0.0.1, https), so a
 * page opened by a LAN address over plain http falls back to selecting a hidden textarea. Resolves false if both fail.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Refused (no permission, page not focused): try the fallback.
  }
  if (typeof document.execCommand !== 'function') return false
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
  }
}

/**
 * A code box (its `<pre>` as children) with a Copy button in its top-right corner. The button sits outside the
 * `<pre>`, so it stays put while long lines scroll sideways. `text` is what is copied: pass the whole text, not the
 * part shown, or a function read at click time.
 */
export function CodeBox({ text, children }: { text: string | (() => string); children: ReactNode }) {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    const ok = await copyText(typeof text === 'function' ? text() : text)
    setState(ok ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), RESET_MS)
  }

  return (
    <div className={styles.box}>
      {children}
      <button type="button" className={styles.copy} data-state={state} aria-live="polite" onClick={() => void copy()}>
        {LABEL[state]}
      </button>
    </div>
  )
}
