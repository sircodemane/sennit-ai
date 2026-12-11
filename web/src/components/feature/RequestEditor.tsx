import { useId, useState } from 'react'
import type { FeatureView, ProposedTask, TaskRequestAsk } from '../../../../shared/workflow.ts'
import { otherName } from '../../connections.ts'
import { useFeatureAct } from '../../featureActions.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import styles from './TaskPanel.module.css'
import { FIELDS } from './TaskEditor.tsx'

/** The requested task as the fields hold it: areas as the one-per-line text. */
type Fields = Record<'title' | 'now' | 'want' | 'doneWhen' | 'testFirst' | 'areas', string>

/** The task to send: areas trimmed with empties dropped, a blank testFirst left out. */
function toTask(f: Fields): ProposedTask {
  const task: ProposedTask = {
    title: f.title, now: f.now, want: f.want, doneWhen: f.doneWhen,
    areas: f.areas.split('\n').map((a) => a.trim()).filter((a) => a !== ''),
  }
  if (f.testFirst.trim() !== '') task.testFirst = f.testFirst
  return task
}

/** Another feature's request for a task, open for editing before you accept it. */
export function RequestEditor({ feature, ask, onClose }: { feature: FeatureView; ask: TaskRequestAsk; onClose: () => void }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const id = useId()
  const requester = useSennit((s) => s.features[ask.from.featureId])
  const projects = useSennit((s) => s.projects)
  const requesterName = requester ? otherName(feature, requester, projects) : ask.from.title
  const [fields, setFields] = useState<Fields>(() => ({
    title: ask.task.title, now: ask.task.now, want: ask.task.want, doneWhen: ask.task.doneWhen,
    testFirst: ask.task.testFirst ?? '', areas: ask.task.areas.join('\n'),
  }))
  const set = (patch: Partial<Fields>) => setFields({ ...fields, ...patch })
  const complete = [fields.title, fields.now, fields.want, fields.doneWhen].every((v) => v.trim() !== '')

  // The server refuses an accept until the feature has a saved plan.
  const noPlanYet = feature.phase === 'requirements' || feature.phase === 'planning'

  const accept = async () => {
    if (await act({ type: 'answer_ask', askId: ask.id, answer: 'accept', task: toTask(fields) })) onClose()
  }

  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>{`Task requested by ${requesterName}`}</h3>
      <p className={styles.muted}>{ask.why}</p>
      {FIELDS.map(({ field, label, rows }) => (
        <div key={field} className={styles.note}>
          <label className={styles.noteLabel} htmlFor={`${id}-${field}`}>{label}</label>
          {rows === undefined ? (
            <input id={`${id}-${field}`} className={styles.noteBox} disabled={busy} value={fields[field]} onChange={(e) => set({ [field]: e.target.value })} />
          ) : (
            <textarea id={`${id}-${field}`} className={styles.noteBox} disabled={busy} rows={rows} value={fields[field]} onChange={(e) => set({ [field]: e.target.value })} />
          )}
        </div>
      ))}
      <div className={styles.note}>
        <label className={styles.noteLabel} htmlFor={`${id}-areas`}>Areas</label>
        <textarea
          id={`${id}-areas`} className={styles.noteBox} disabled={busy} rows={2} placeholder="One per line"
          value={fields.areas} onChange={(e) => set({ areas: e.target.value })}
        />
      </div>
      <div className={styles.actions}>
        <Button variant="primary" disabled={busy || !complete || noPlanYet} onClick={() => void accept()}>Accept</Button>
        <Button disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
      {noPlanYet && <p className={styles.muted}>Accept once its plan is saved</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  )
}
