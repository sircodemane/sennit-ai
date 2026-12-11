import { useId, useState } from 'react'
import { isExternalRef, parseRef, type FeatureView, type NeedsYouReason, type Task, type TaskStatus } from '../../../../shared/workflow.ts'
import type { SessionState } from '../../../../shared/types.ts'
import { openFromPanel, useFeatureAct } from '../../featureActions.ts'
import { useSennit } from '../../store.ts'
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

/** Why a task that was never linked needs you: its dependencies can be removed. */
const LINK_REASONS: NeedsYouReason[] = ['dependency_lost', 'stack_conflict', 'link_failed']

/** The feature a ref names, as the store has it; and its task's 1-based number there. */
function refTarget(features: Record<string, FeatureView>, ref: string): { feature?: FeatureView; task?: Task; n?: number } {
  const p = parseRef(ref)
  const feature = p ? features[p.featureId] : undefined
  if (!p || !feature) return {}
  const ordered = [...feature.tasks].sort((a, b) => a.order - b.order)
  const i = ordered.findIndex((t) => t.id === p.taskId)
  return i < 0 ? { feature } : { feature, task: ordered[i], n: i + 1 }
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
  const running = feature.phase === 'running'
  const current = running && currentTask(feature)?.id === task.id
  const review = reviewLine(task)
  // The server takes task actions only while running, on a task in your review or stuck.
  const actionable = running && (task.status === 'your_review' || task.status === 'needs_you')
  const needs = task.status === 'needs_you' ? task.needsYou : undefined
  const canRetry = needs?.retry === 'implementer' || needs?.retry === 'fixer' || needs?.retry === 'reviewer' || needs?.retry === 'link'
  const liveId = feature.live?.sessionId
  const features = useSennit((s) => s.features)
  const blocked = running && task.status === 'blocked'
  const externalRefs = task.dependsOn.filter(isExternalRef)
  const canRemove = blocked || (actionable && needs !== undefined && LINK_REASONS.includes(needs.reason))
  const waitingOn = blocked
    ? externalRefs.flatMap((ref) => {
      const { feature: up, task: upTask, n } = refTarget(features, ref)
      if (upTask?.status === 'approved') return []
      return [up && n !== undefined ? `${up.title} · task ${n}` : ref]
    })
    : []
  const removeButtons = canRemove
    ? externalRefs.map((ref) => (
      <Button key={ref} disabled={busy} onClick={() => void act({ type: 'remove_dependency', taskId: task.id, ref })}>
        {`Remove dependency on ${refTarget(features, ref).feature?.title ?? ref}`}
      </Button>
    ))
    : []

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
      {waitingOn.map((line) => <p key={line} className={styles.muted}>{`Waiting on ${line}`}</p>)}
      {blocked && (task.ready || removeButtons.length > 0) && (
        <div className={styles.actions}>
          {task.ready && <Button variant="primary" disabled={busy} onClick={() => void act({ type: 'start_task', taskId: task.id })}>Start</Button>}
          {removeButtons}
        </div>
      )}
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
              {needs?.retry !== 'link' && <Button disabled={busy} onClick={() => setWriting(true)}>Request changes…</Button>}
              <Button disabled={busy} onClick={() => void act({ type: 'approve', taskId: task.id })}>Approve anyway</Button>
              {removeButtons}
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
