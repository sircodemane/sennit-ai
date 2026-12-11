import { useId, useState } from 'react'
import { isExternalRef, type CallMade, type FeatureView, type NeedsYouReason, type Task, type TaskStatus } from '../../../../shared/workflow.ts'
import type { SessionState } from '../../../../shared/types.ts'
import { openFromPanel, showFeature, useFeatureAct } from '../../featureActions.ts'
import { needDetail, otherName, refInfo, requestLines, waitedOnBy, waitLine } from '../../connections.ts'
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

/** A call Claude made on its own, with a link to the session that explains it. */
export function CallLine({ feature, call }: { feature: FeatureView; call: CallMade }) {
  return (
    <p className={styles.call}>
      {`Call made: ${call.text} `}
      <button type="button" className={styles.link} onClick={() => openFromPanel(feature.id, { kind: 'session', sessionId: call.sessionId })}>why</button>
    </p>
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
  const projects = useSennit((s) => s.projects)
  const blocked = running && task.status === 'blocked'
  const externalRefs = task.dependsOn.filter(isExternalRef)
  const canRemove = blocked || (actionable && needs !== undefined && LINK_REASONS.includes(needs.reason))
  const waits = task.status === 'blocked'
    ? externalRefs.flatMap((ref) => {
      if (refInfo(features, ref).task?.status === 'approved') return []
      return [{ ref, ...waitLine(feature, ref, features, projects) }]
    })
    : []
  const requester = task.requestedBy ? refInfo(features, `${task.requestedBy.featureId}/${task.requestedBy.taskId}`) : undefined
  const requestedBy = task.requestedBy && (requester?.feature && requester.n !== undefined
    ? `Requested by ${otherName(feature, requester.feature, projects)} · task ${requester.n}`
    : `Requested by ${task.requestedBy.title}`)
  const calls = (feature.calls ?? []).filter((c) => c.taskId === task.id)
  const otherFeature = (ref: string) => {
    const { feature: other, n } = refInfo(features, ref)
    if (!other) return 'a deleted feature'
    return n === undefined ? otherName(feature, other, projects) : `${otherName(feature, other, projects)} · task ${n}`
  }
  const removeButtons = canRemove
    ? externalRefs.map((ref) => (
      <Button key={ref} disabled={busy} onClick={() => void act({ type: 'remove_dependency', taskId: task.id, ref })}>
        {`Remove dependency on ${otherFeature(ref)}`}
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
      {actionable && needs && <p className={styles.need}>{`${REASON_LABEL[needs.reason]}: ${needDetail(needs, feature, features, projects)}`}</p>}
      {waits.map((w) => (
        // "Waiting on" sits inside the button: a button is an atomic inline box, so text outside it would leave it alone
        // on its own line whenever the link text wraps.
        <p key={w.ref} className={styles.muted}>
          {w.featureId !== undefined
            ? <button type="button" className={`${styles.link} ${styles.wait}`} data-wait onClick={() => { showFeature(w.featureId!); useSennit.setState({ panelOpen: true }) }}>{`Waiting on ${w.text}`}</button>
            : <span className={styles.wait} data-wait>{`Waiting on ${w.text}`}</span>}
        </p>
      ))}
      {requestLines(task, feature, features, projects).map((line) => <p key={line.key} className={styles.muted}>{line.text}</p>)}
      {requestedBy && <p className={styles.muted}>{requestedBy}</p>}
      {waitedOnBy(feature, task.id, features, projects).map((line) => <p key={line.key} className={styles.muted}>{line.text}</p>)}
      {calls.map((c) => <CallLine key={c.id} feature={feature} call={c} />)}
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
