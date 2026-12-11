import type { Attention, FeatureView } from '../../../../shared/workflow.ts'
import { showFeature } from '../../featureActions.ts'
import { REASON_LABEL, askTitle, taskNumber } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import styles from '../DecisionCard.module.css'

function kindLabel(f: FeatureView, a: Attention): string {
  if (a.kind === 'push') return f.push?.error !== undefined ? 'push failed' : 'ready to push'
  if (a.kind === 'start_ready') return 'Ready to start'
  if (a.kind === 'plan_review') return 'Plan review'
  if (a.kind === 'task_review') return 'Task review'
  if (a.kind === 'ask') {
    const ask = f.asks?.find((x) => x.id === a.askId)
    return ask ? askTitle(f, ask) : 'Asks you'
  }
  return a.reason ? `Needs you: ${REASON_LABEL[a.reason]}` : 'Needs you'
}

/** A feature waiting on you. Answering happens in the feature's panel; this opens it. */
export function FeatureCard({ feature, attention }: { feature: FeatureView; attention: Attention }) {
  const task = feature.tasks.find((t) => t.id === attention.taskId)
  const open = () => {
    // A task review opens on its diff, with the narrow panel closed so the diff shows; the rest are answered in the panel.
    const review = attention.kind === 'task_review' && attention.taskId !== undefined
    showFeature(feature.id, review ? { kind: 'task', taskId: attention.taskId!, tab: 'diff' } : { kind: 'live' })
    useSennit.setState({ panelOpen: !review })
  }
  return (
    <div className={styles.card} data-feature-card={feature.id} data-kind={attention.kind}>
      <div className={styles.kind}>{kindLabel(feature, attention)}</div>
      <div className={styles.head}>{feature.title}</div>
      {task && <div className={styles.note}>{`${taskNumber(feature, task.id)} · ${task.title}`}</div>}
      {attention.kind === 'push' && (
        <div className={styles.note}>
          {feature.push?.error ?? `Approved work for ${feature.clone?.branch ?? feature.worktree?.branch ?? feature.title} is waiting to go to your project folder.`}
        </div>
      )}
      <div className={styles.btns}>
        <Button variant="primary" onClick={open}>
          Open
        </Button>
      </div>
    </div>
  )
}
