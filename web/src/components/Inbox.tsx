import { useMemo } from 'react'
import { featureCards } from '../featureLabels.ts'
import { useSennit } from '../store.ts'
import { Badge } from '../ui/Badge.tsx'
import { DecisionCard } from './DecisionCard.tsx'
import { AskCard, StartReadyCard } from './feature/AskCard.tsx'
import { FeatureCard } from './feature/FeatureCard.tsx'
import styles from './Inbox.module.css'

/**
 * Features waiting on you, then every open decision across all sessions, oldest first (the server's order).
 * `hidden` hides it without unmounting, so half-typed answers and notes in its cards survive (see NeedsYouTab).
 */
export function Inbox({ hidden }: { hidden?: boolean }) {
  const decisions = useSennit((s) => s.decisions)
  const features = useSennit((s) => s.features)
  const cards = useMemo(() => featureCards(features), [features])
  return (
    <aside className={styles.inbox} data-region="inbox" aria-label="Needs you" hidden={hidden}>
      <h2 className={styles.title}>
        Needs you <Badge count={decisions.length + cards.length} />
      </h2>
      {decisions.length + cards.length === 0 && <p className={styles.empty}>Nothing needs you right now.</p>}
      {cards.map((c) => {
        const a = c.attention
        if (a.kind === 'ask') {
          const ask = c.feature.asks?.find((x) => x.id === a.askId)
          return ask ? <AskCard key={ask.id} feature={c.feature} ask={ask} /> : null
        }
        if (a.kind === 'start_ready' && a.taskId !== undefined) {
          return <StartReadyCard key={`${c.feature.id}:start_ready:${a.taskId}`} feature={c.feature} taskId={a.taskId} />
        }
        return <FeatureCard key={`${c.feature.id}:${a.kind}`} feature={c.feature} attention={a} />
      })}
      {decisions.map((d) => (
        <DecisionCard key={d.id} decision={d} />
      ))}
    </aside>
  )
}
