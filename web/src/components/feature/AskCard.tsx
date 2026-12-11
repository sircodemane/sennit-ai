import { useState } from 'react'
import type { Ask, FeatureView } from '../../../../shared/workflow.ts'
import { taskNumber } from '../../../../shared/workflow.ts'
import { escalationSenders, otherName, refInfo } from '../../connections.ts'
import { showFeature, useFeatureAct } from '../../featureActions.ts'
import { askTitle } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { useMinuteClock } from '../../useMinuteClock.ts'
import { ageLabel } from '../DecisionCard.tsx'
import cardStyles from '../DecisionCard.module.css'
import styles from './AskCard.module.css'

function useProjectName(feature: FeatureView): string {
  return useSennit((s) => s.projects.find((p) => p.id === feature.projectId)?.name) ?? feature.title
}

function Top({ feature, at }: { feature: FeatureView; at?: string }) {
  const project = useProjectName(feature)
  const now = useMinuteClock()
  return (
    <div className={styles.top}>
      <span className={styles.where}>{`${project} · ${feature.title}`}</span>
      {at !== undefined && <span className={styles.age}>{ageLabel(at, now)}</span>}
    </div>
  )
}

const SIZE = {
  small: { text: 'small, in scope', cls: styles.small },
  changes_plan: { text: 'changes the plan', cls: styles.big },
} as const

/** One question from another feature or an assessor, answered in the card. */
export function AskCard({ feature, ask }: { feature: FeatureView; ask: Ask }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const projects = useSennit((s) => s.projects)
  const features = useSennit((s) => s.features)
  const [declining, setDeclining] = useState(false)
  const [note, setNote] = useState('')
  const answer = (a: 'accept' | 'decline', text?: string) =>
    act({ type: 'answer_ask', askId: ask.id, answer: a, ...(text ? { note: text } : {}) })
  const openAssessor = () => {
    if (ask.kind === 'escalation' || ask.kind === 'apply_calls') showFeature(feature.id, { kind: 'session', sessionId: ask.sessionId })
  }
  const openFeature = () => {
    showFeature(feature.id)
    useSennit.setState({ panelOpen: true })
  }
  const edit = () => {
    showFeature(feature.id)
    useSennit.setState({ askEdit: { featureId: feature.id, askId: ask.id }, panelOpen: true })
  }
  const requester = ask.kind === 'task_request' ? (features[ask.from.featureId] ?? undefined) : undefined
  const requesterName = requester ? otherName(feature, requester, projects) : ask.kind === 'task_request' ? ask.from.title : ''
  const who = ask.kind === 'escalation' ? escalationSenders(ask, feature, features, projects).join(', ') : requesterName

  let body: React.ReactNode = null
  let buttons: React.ReactNode = null
  if (ask.kind === 'task_request') {
    const size = ask.size ? SIZE[ask.size] : undefined
    body = (
      <>
        <div className={styles.quote}>
          <span>{ask.task.title}</span>
          <span className={styles.why}>{`Why: ${ask.why}`}</span>
        </div>
        {size && <span className={`${styles.size} ${size.cls}`}>{size.text}</span>}
        {ask.sizeNote && <div className={cardStyles.note}>{ask.sizeNote}</div>}
        {ask.placement?.reason && <div className={cardStyles.note}>{`Goes in as task ${ask.placement.position}: ${ask.placement.reason}`}</div>}
      </>
    )
    // The server refuses an accept until the feature has a saved plan.
    const noPlanYet = feature.phase === 'requirements' || feature.phase === 'planning'
    buttons = (
      <>
        {noPlanYet ? <span className={cardStyles.note}>Accept once its plan is saved</span> : (
          <>
            <Button variant="primary" disabled={busy} onClick={() => void answer('accept')}>Accept</Button>
            <Button disabled={busy} onClick={edit}>Edit…</Button>
          </>
        )}
        <Button disabled={busy} onClick={() => setDeclining(true)}>Decline…</Button>
        <Button disabled={busy} onClick={openFeature}>Open</Button>
      </>
    )
  } else if (ask.kind === 'escalation') {
    body = (
      <div className={styles.body}>
        <span>{ask.reasoning}</span>
        {ask.suggestion !== '' && <span>{ask.suggestion}</span>}
      </div>
    )
    buttons = (
      <>
        {ask.edits.length > 0 && <Button variant="primary" disabled={busy} onClick={() => void answer('accept')}>Apply suggested edits</Button>}
        <Button disabled={busy} onClick={openAssessor}>Open</Button>
        <Button disabled={busy} onClick={() => void answer('decline')}>Dismiss</Button>
      </>
    )
  } else if (ask.kind === 'apply_calls') {
    body = (
      <div className={styles.body}>
        {ask.calls.map((c, i) => <span key={i}>{c.text}</span>)}
      </div>
    )
    buttons = (
      <>
        <Button variant="primary" disabled={busy} onClick={() => void answer('accept')}>Apply</Button>
        <Button disabled={busy} onClick={openAssessor}>Open</Button>
        <Button disabled={busy} onClick={() => void answer('decline')}>Dismiss</Button>
      </>
    )
  } else {
    body = <div className={styles.body}>{`Task ${taskNumber(feature, ask.taskId)} asked for "${ask.task.title}". Why: ${ask.why}`}</div>
    buttons = (
      <>
        <Button variant="primary" disabled={busy} onClick={() => void answer('accept')}>Start a new feature</Button>
        <Button disabled={busy} onClick={openFeature}>Open</Button>
        <Button disabled={busy} onClick={() => void answer('decline')}>Dismiss</Button>
      </>
    )
  }

  return (
    <div className={cardStyles.card} data-ask-card={ask.id} data-kind={ask.kind}>
      <Top feature={feature} at={ask.at} />
      <div className={cardStyles.kind}>{askTitle(feature, ask, who || undefined)}</div>
      {body}
      {declining ? (
        <>
          <label className={styles.noteBox}>
            {`Why? (${requesterName} sees this)`}
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className={cardStyles.btns}>
            <Button variant="primary" disabled={busy || note.trim() === ''} onClick={() => void answer('decline', note.trim()).then((ok) => ok && setDeclining(false))}>Decline</Button>
            <Button disabled={busy} onClick={() => setDeclining(false)}>Cancel</Button>
          </div>
        </>
      ) : (
        <div className={cardStyles.btns}>{buttons}</div>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  )
}

/** A blocked task whose dependencies are met, waiting for your word to start. */
export function StartReadyCard({ feature, taskId }: { feature: FeatureView; taskId: string }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const projects = useSennit((s) => s.projects)
  const features = useSennit((s) => s.features)
  const t = feature.tasks.find((x) => x.id === taskId)
  const lines = (t?.dependsOn ?? [])
    .filter((ref) => ref.includes('/'))
    .map((ref) => {
      const { feature: other, n } = refInfo(features, ref)
      return other && n !== undefined ? { ref, text: `${otherName(feature, other, projects)} task ${n} → approved` } : undefined
    })
    .filter((l): l is { ref: string; text: string } => l !== undefined)
  const open = () => {
    showFeature(feature.id)
    useSennit.setState({ panelOpen: true })
  }
  return (
    <div className={cardStyles.card} data-feature-card={feature.id} data-kind="start_ready">
      <Top feature={feature} />
      <div className={cardStyles.kind}>{`Ready to start task ${taskNumber(feature, taskId)}`}</div>
      {lines.length > 0 && <div className={styles.body}>{lines.map((l) => <span key={l.ref}>{l.text}</span>)}</div>}
      <div className={cardStyles.btns}>
        <Button variant="primary" disabled={busy} onClick={() => void act({ type: 'start_task', taskId })}>Start</Button>
        <Button disabled={busy} onClick={open}>Open</Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  )
}
