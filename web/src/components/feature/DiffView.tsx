import type { DiffFile } from '../../../../shared/workflow.ts'
import styles from './DiffView.module.css'
import featureStyles from './FeatureScreen.module.css'
import { useTaskData } from './useTaskData.tsx'

function FileDiff({ file }: { file: DiffFile }) {
  const name = file.oldPath !== undefined && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path
  return (
    <details open className={styles.file}>
      <summary className={styles.summary}>
        <span className={styles.path}>{name}</span>
        <span className={styles.counts}>{`+${file.added} −${file.removed}`}</span>
      </summary>
      {file.binary ? (
        <p className={styles.note}>Binary file, not shown</p>
      ) : file.tooLarge ? (
        <p className={styles.note}>Too large to show here</p>
      ) : (
        file.hunks.map((h, i) => (
          <div key={i} className={styles.hunk}>
            <div className={styles.hunkHeader}>{h.header}</div>
            {h.lines.map((l, j) => (
              <div key={j} className={l.kind === '+' ? `${styles.line} ${styles.add}` : l.kind === '-' ? `${styles.line} ${styles.del}` : styles.line}>
                {`${l.kind}${l.text}`}
              </div>
            ))}
          </div>
        ))
      )}
    </details>
  )
}

/** A task's diff, read-only and unified. `version` changes when the task does, so the diff refetches. */
export function DiffView({ featureId, taskId, version }: { featureId: string; taskId: string; version: string }) {
  const { data, status } = useTaskData<DiffFile[]>(featureId, taskId, 'diff', version)
  if (!data) return status
  if (data.length === 0) return <div className={featureStyles.status}>No changes</div>
  return (
    <div className={styles.diff}>
      {data.map((f) => (
        <FileDiff key={`${f.oldPath ?? ''}>${f.path}`} file={f} />
      ))}
    </div>
  )
}
