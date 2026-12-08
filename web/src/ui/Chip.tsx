import type { ReactNode } from 'react'
import styles from './ui.module.css'

export function Chip({ children, mono, title }: { children: ReactNode; mono?: boolean; title?: string }) {
  return (
    <span className={mono ? `${styles.chip} ${styles.mono}` : styles.chip} title={title}>
      {children}
    </span>
  )
}
