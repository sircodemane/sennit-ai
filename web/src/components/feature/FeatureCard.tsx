import type { Attention, FeatureView } from '../../../../shared/workflow.ts'
import { showFeature } from '../../featureActions.ts'
import { REASON_LABEL, taskNumber } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import styles from '../DecisionCard.module.css'

function kindLabel(a: Attention): string {
  if (a.kind === 'plan_review') return 'Plan review'
  if (a.kind === 'task_review') return 'Task review'
  return a.reason ? `Needs you: ${REASON_LABEL[a.reason]}` : 'Needs you'
}

/** A feature waiting on you. Answering happens in the feature's panel; this opens it. */
export function FeatureCard({ feature, attention }: { feature: FeatureView; attention: Attention }) {
  const task = feature.tasks.find((t) => t.id === attention.taskId)
  const open = () => {
    const pane = attention.kind === 'task_review' && attention.taskId !== undefined
      ? ({ kind: 'task', taskId: attention.taskId, tab: 'diff' } as const)
      : ({ kind: 'live' } as const)
    showFeature(feature.id, pane)
    useSennit.setState({ panelOpen: true })
  }
  return (
    <div className={styles.card} data-feature-card={feature.id} data-kind={attention.kind}>
      <div className={styles.kind}>{kindLabel(attention)}</div>
      <div className={styles.head}>{feature.title}</div>
      {task && <div className={styles.note}>{`${taskNumber(feature, task.id)} · ${task.title}`}</div>}
      <div className={styles.btns}>
        <Button variant="primary" onClick={open}>
          Open
        </Button>
      </div>
    </div>
  )
}
