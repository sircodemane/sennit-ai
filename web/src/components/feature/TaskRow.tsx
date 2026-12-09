import { useId, useState } from 'react'
import type { FeatureView, Task, TaskStatus } from '../../../../shared/workflow.ts'
import type { SessionState } from '../../../../shared/types.ts'
import { openFromPanel, useFeatureAct } from '../../featureActions.ts'
import { currentTask, REASON_LABEL, reviewLine, sessionLinkLabel, TASK_STATUS_LABEL } from '../../featureLabels.ts'
import { Button } from '../../ui/Button.tsx'
import { Chip } from '../../ui/Chip.tsx'
import { StatusDot } from '../StatusDot.tsx'
import styles from './TaskPanel.module.css'

function dotFor(status: TaskStatus): SessionState {
  if (status === 'your_review' || status === 'needs_you') return 'needs_you'
  if (status === 'implementing' || status === 'agent_review' || status === 'fixing') return 'working'
  return 'idle'
}

/** The note box Request changes… opens: Send posts the trimmed note. */
function ChangesNote({ busy, onSend, onCancel }: { busy: boolean; onSend: (note: string) => void; onCancel: () => void }) {
  const [note, setNote] = useState('')
  const id = useId()
  return (
    <div className={styles.note}>
      <label className={styles.noteLabel} htmlFor={id}>What should change?</label>
      <textarea id={id} className={styles.noteBox} rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      <div className={styles.actions}>
        <Button variant="primary" disabled={busy || note.trim() === ''} onClick={() => onSend(note.trim())}>Send</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/** One task in the panel: its status, its sessions, and what you can do with it now. `index` is its 1-based number. */
export function TaskRow({ feature, task, index, onEdit }: { feature: FeatureView; task: Task; index: number; onEdit?: (taskId: string) => void }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const [writing, setWriting] = useState(false)
  const current = feature.phase === 'running' && currentTask(feature)?.id === task.id
  const review = reviewLine(task)
  // The server takes task actions only while running, on a task in your review or stuck.
  const actionable = feature.phase === 'running' && (task.status === 'your_review' || task.status === 'needs_you')
  const needs = task.status === 'needs_you' ? task.needsYou : undefined
  const canRetry = needs?.retry === 'implementer' || needs?.retry === 'fixer' || needs?.retry === 'reviewer'
  const liveId = feature.live?.sessionId

  const sendChanges = async (note: string) => {
    if (await act({ type: 'request_changes', taskId: task.id, note })) setWriting(false)
  }

  return (
    <li className={styles.task} data-current={current}>
      <div className={styles.taskHead}>
        <StatusDot state={dotFor(task.status)} />
        <span className={styles.taskTitle} data-task-title>{`${index} · ${task.title}`}</span>
        <Chip>{TASK_STATUS_LABEL[task.status]}</Chip>
      </div>
      {(task.sessions.length > 0 || task.startCommit !== undefined) && (
        <div className={styles.links}>
          {task.sessions.map((s) => (
            <button key={s.sessionId} type="button" className={styles.link} onClick={() => openFromPanel(feature.id, s.sessionId === liveId ? { kind: 'live' } : { kind: 'session', sessionId: s.sessionId })}>
              {sessionLinkLabel(s)}{s.sessionId === liveId ? ' ●' : ''}
            </button>
          ))}
          {task.startCommit !== undefined && (
            <button type="button" className={styles.link} onClick={() => openFromPanel(feature.id, { kind: 'task', taskId: task.id, tab: 'diff' })}>
              Diff
            </button>
          )}
        </div>
      )}
      {review !== undefined && <p className={styles.line}>{review}</p>}
      {actionable && needs && <p className={styles.need}>{`${REASON_LABEL[needs.reason]}: ${needs.detail}`}</p>}
      {actionable && !writing && (
        <div className={styles.actions}>
          {task.status === 'your_review' ? (
            <>
              <Button variant="primary" disabled={busy} onClick={() => void act({ type: 'approve', taskId: task.id })}>Approve</Button>
              <Button disabled={busy} onClick={() => setWriting(true)}>Request changes…</Button>
            </>
          ) : (
            <>
              {canRetry && <Button variant="primary" disabled={busy} onClick={() => void act({ type: 'retry', taskId: task.id })}>Retry</Button>}
              <Button disabled={busy} onClick={() => setWriting(true)}>Request changes…</Button>
              <Button disabled={busy} onClick={() => void act({ type: 'approve', taskId: task.id })}>Approve anyway</Button>
              {onEdit && <Button disabled={busy} onClick={() => onEdit(task.id)}>Edit task</Button>}
              <Button disabled={busy} onClick={() => void act({ type: 'skip', taskId: task.id })}>Skip</Button>
              {needs?.reason === 'stopped_without_finishing' && (
                <Button disabled={busy} onClick={() => void act({ type: 'nudge' })}>Nudge</Button>
              )}
            </>
          )}
        </div>
      )}
      {actionable && writing && <ChangesNote busy={busy} onSend={(n) => void sendChanges(n)} onCancel={() => setWriting(false)} />}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </li>
  )
}
