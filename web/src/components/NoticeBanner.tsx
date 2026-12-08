import styles from './Item.module.css'

export function NoticeBanner({ level, text }: { level: string; text: string }) {
  const label = level.charAt(0).toUpperCase() + level.slice(1)
  return (
    <div
      className={level === 'error' ? `${styles.notice} ${styles.noticeError}` : styles.notice}
      data-level={level}
      role={level === 'error' ? 'alert' : 'status'}
    >
      <span className={styles.noticeLevel}>{label}</span> {text}
    </div>
  )
}
