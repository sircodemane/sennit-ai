import styles from './ui.module.css'

/** The round count of open decisions; nothing at zero. */
export function Badge({ count }: { count: number }) {
  if (count <= 0) return null
  return <span className={styles.badge}>{count}</span>
}
