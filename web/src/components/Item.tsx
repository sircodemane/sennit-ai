import { formatDuration } from '../format.ts'
import type { TimelineItem } from '../timeline.ts'
import { ActionRow } from './ActionRow.tsx'
import { InlineDecision } from './DecisionCard.tsx'
import styles from './Item.module.css'
import { Markdown } from './Markdown.tsx'
import { NoticeBanner } from './NoticeBanner.tsx'

/** One timeline entry, whatever its kind. Action rows render their children through this too. */
export function Item({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case 'user': {
      // Only a message that never started is "never sent"; one that ran and was interrupted looks sent.
      const neverSent = item.queue === 'cancelled' && !item.started
      return (
        <div className={styles.user}>
          <div className={styles.bubble} data-cancelled={neverSent ? 'true' : undefined}>
            {item.text}
          </div>
          {neverSent && <div className={styles.cancelledNote}>Cancelled, never sent</div>}
        </div>
      )
    }
    case 'text':
      return <Markdown text={item.text} />
    case 'thinking':
      return (
        <details className={styles.thinking}>
          <summary>Thinking</summary>
          <div className={styles.thinkingText}>{item.text}</div>
        </details>
      )
    case 'action':
      return <ActionRow item={item} />
    case 'notice':
      return <NoticeBanner level={item.level} text={item.text} />
    case 'skill':
      return (
        <details className={styles.thinking}>
          <summary>Skill text</summary>
          <div className={styles.thinkingText}>{item.text}</div>
        </details>
      )
    case 'decision':
      return <InlineDecision item={item} />
    case 'turn':
      if (item.stopped) {
        return <div className={styles.turnEnd}>{item.durationMs !== undefined ? `Stopped after ${formatDuration(item.durationMs)}` : 'Stopped'}</div>
      }
      return item.ok ? (
        <div className={styles.turnEnd}>{item.durationMs !== undefined ? `Finished in ${formatDuration(item.durationMs)}` : 'Finished'}</div>
      ) : (
        <div className={`${styles.turnEnd} ${styles.turnFailed}`}>{`Turn failed${item.error ? `: ${item.error}` : ''}`}</div>
      )
  }
}
