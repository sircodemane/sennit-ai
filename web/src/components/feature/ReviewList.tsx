import type { ReviewRecord } from '../../../../shared/workflow.ts'
import { Chip } from '../../ui/Chip.tsx'
import featureStyles from './FeatureScreen.module.css'
import styles from './DiffView.module.css'
import { useTaskData } from './useTaskData.tsx'

/** The agent review rounds of a task, newest first. `version` changes when the task does, so the list refetches. */
export function ReviewList({ featureId, taskId, version }: { featureId: string; taskId: string; version: string }) {
  const { data, status } = useTaskData<ReviewRecord[]>(featureId, taskId, 'reviews', version)
  if (!data) return status
  if (data.length === 0) return <div className={featureStyles.status}>No agent review yet.</div>
  return (
    <div className={styles.diff}>
      {[...data].reverse().map((r) => (
        <section key={r.sessionId + r.pass + ':' + r.round} className={styles.reviewRound}>
          <h3 className={styles.reviewHead}>
            <span>{`Pass ${r.pass} · round ${r.round}`}</span>
            <span className={styles.counts}>{r.result === 'clean' ? 'Clean' : `${r.issues.length} ${r.issues.length === 1 ? 'issue' : 'issues'}`}</span>
          </h3>
          {r.issues.map((issue, i) => (
            <div key={i} className={styles.issue}>
              <Chip>{issue.severity}</Chip>
              <span className={styles.path}>{issue.file}</span>
              <p className={styles.problem}>{issue.problem}</p>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
