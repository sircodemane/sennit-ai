import type { TimelineItem } from '../timeline.ts'
import { ActionRow } from './ActionRow.tsx'
import { InlineDecision } from './DecisionCard.tsx'
import { Markdown } from './Markdown.tsx'
import { NoticeBanner } from './NoticeBanner.tsx'

/** One timeline entry, whatever its kind. Action rows render their children through this too. */
export function Item({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case 'user':
      return <div className="user-message">{item.text}</div>
    case 'text':
      return <Markdown text={item.text} />
    case 'thinking':
      return (
        <details className="thinking">
          <summary>Thinking</summary>
          <div className="thinking-text">{item.text}</div>
        </details>
      )
    case 'action':
      return <ActionRow item={item} />
    case 'notice':
      return <NoticeBanner level={item.level} text={item.text} />
    case 'decision':
      return <InlineDecision decisionId={item.decisionId} />
    case 'turn':
      return item.ok ? <hr className="turn-end" /> : <div className="turn-end turn-failed error-text">Turn failed{item.error ? `: ${item.error}` : ''}</div>
  }
}
