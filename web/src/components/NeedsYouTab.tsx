import type { KeyboardEvent } from 'react'
import { closeAgentPanel } from '../agentPanel.ts'
import { attentionCount } from '../attention.ts'
import { useSennit } from '../store.ts'
import styles from './NeedsYouTab.module.css'

/**
 * Needs you, shrunk to a strip while the subagent panel has its place (middle window widths). It shows the count only:
 * a decision arriving updates it and takes the attention colour, but never swaps Needs you back by itself. Clicking it,
 * or Esc on it, closes the panel and brings Needs you back. `onOpen` replaces that (a plugin beside its session closes).
 */
export function NeedsYouTab({ onOpen }: { onOpen?: () => void } = {}) {
  const n = useSennit(attentionCount)
  const close = () => (onOpen ? onOpen() : closeAgentPanel({ restoreFocus: true }))
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    close()
  }
  return (
    <button type="button" className={styles.tab} aria-label={`Needs you, ${n} waiting`} data-waiting={n > 0} onClick={close} onKeyDown={onKeyDown}>
      <span className={styles.label}>Needs you</span>
      <span className={styles.count}>{n}</span>
    </button>
  )
}
