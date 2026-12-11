import styles from './ui.module.css'

/** An error line with a × that dismisses it. `className` sets its place and size; the colour and the × come from here. */
export function ErrorLine({ message, onDismiss, className }: { message: string; onDismiss(): void; className?: string }) {
  return (
    <div className={className ? `${styles.errorLine} ${className}` : styles.errorLine} role="alert">
      <span className={styles.errorText}>
        {message}
      </span>
      <button type="button" className={styles.dismiss} aria-label="Dismiss error" title="Dismiss" onClick={onDismiss}>
        ×
      </button>
    </div>
  )
}
