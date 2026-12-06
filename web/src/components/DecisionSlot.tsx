import { useSennit } from '../store.ts'

/** Placeholder: Task 19 replaces this with DecisionCard. A card is live only while the store still lists it. */
export function DecisionSlot({ decisionId }: { decisionId: string }) {
  const live = useSennit((s) => s.decisions.some((d) => d.id === decisionId))
  return <div className={live ? 'decision-slot' : 'decision-slot closed'}>{live ? 'Waiting for your answer in Needs you' : 'Answered or withdrawn'}</div>
}
