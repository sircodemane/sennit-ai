import { useEffect, useState } from 'react'
import { pushPending } from '../../../../shared/workflow.ts'
import type { FeatureView, SetupRecord } from '../../../../shared/workflow.ts'
import { connections, landingLine, otherName } from '../../connections.ts'
import { openFromPanel, showFeature, useFeatureAct } from '../../featureActions.ts'
import { inboundLine, REASON_LABEL, STAGES, stageIndex, TASK_REVIEW_LABEL } from '../../featureLabels.ts'
import { displayPath } from '../../format.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { Chip } from '../../ui/Chip.tsx'
import screenStyles from './FeatureScreen.module.css'
import styles from './TaskPanel.module.css'
import { DeleteFeature } from './DeleteFeature.tsx'
import { RequestEditor } from './RequestEditor.tsx'
import { TaskEditor } from './TaskEditor.tsx'
import { CallLine, TaskRow } from './TaskRow.tsx'

/** The stages that exist today; the rest are shown greyed. */
const BUILT_STAGES = 3

function Stages({ feature }: { feature: FeatureView }) {
  const now = feature.phase === 'done' ? BUILT_STAGES : stageIndex(feature.phase)
  return (
    <ol className={styles.stages} aria-label="Stages">
      {STAGES.map((name, i) => {
        const later = i >= BUILT_STAGES
        const state = later ? 'later' : i < now ? 'done' : i === now ? 'now' : 'later'
        return (
          <li
            key={name}
            className={styles.stage}
            data-state={state}
            data-coming={later || undefined}
            aria-current={state === 'now' ? 'step' : undefined}
            title={later ? 'Coming later' : undefined}
          >
            {name}
          </li>
        )
      })}
    </ol>
  )
}

/** The features this one waits on, uses or holds up; each opens that feature. */
function Strip({ feature }: { feature: FeatureView }) {
  const features = useSennit((s) => s.features)
  const projects = useSennit((s) => s.projects)
  const { up, down } = connections(feature, features, projects)
  if (up.length === 0 && down.length === 0) return null
  return (
    <nav className={styles.strip} aria-label="Connections">
      {[...up, ...down].map((c) => (
        <button
          key={`${c.label.startsWith('←') ? 'up' : 'down'}:${c.featureId}`}
          type="button"
          className={styles.connection}
          data-waiting={c.waiting || undefined}
          onClick={() => { showFeature(c.featureId); useSennit.setState({ panelOpen: true }) }}
        >
          {c.label}
        </button>
      ))}
    </nav>
  )
}

function TopLinks({ feature }: { feature: FeatureView }) {
  const location = feature.clone ?? feature.worktree
  return (
    <div className={styles.links}>
      {feature.specVersion > 0 && (
        <button type="button" className={styles.link} onClick={() => openFromPanel(feature.id, { kind: 'spec' })}>Spec</button>
      )}
      {feature.tasks.length > 0 && (
        <button type="button" className={styles.link} onClick={() => openFromPanel(feature.id, { kind: 'plan' })}>Plan</button>
      )}
      {location && <Chip mono>{location.branch}</Chip>}
      <span className={styles.muted}>{`Review: ${TASK_REVIEW_LABEL[feature.gates.taskReview]}`}</span>
    </div>
  )
}

/**
 * Whether the approved work has reached the person's project folder, with a way to push it when it hasn't. Under the
 * off gate the clone's path shows while the feature runs, so the person can fetch from it (done shows it below).
 */
function PushStatus({ feature }: { feature: FeatureView }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const homeDir = useSennit((s) => s.homeDir)
  const clone = feature.clone
  if (!clone) return null
  const clonePath = feature.gates.pushBack === 'off' && feature.phase !== 'done' && (
    <p className={`${styles.muted} ${styles.mono}`} title={clone.path}>{displayPath(clone.path, homeDir)}</p>
  )
  if (!pushPending(feature)) {
    if (feature.push?.pushed === undefined) return clonePath || null // nothing approved yet
    return <><p className={styles.muted}>In your project folder</p>{clonePath}</>
  }
  const pushFailure = feature.push?.error
  if (feature.gates.pushBack === 'auto' && pushFailure === undefined) return <p className={styles.line}>Pushing to your project folder…</p>
  return (
    <div className={styles.section}>
      <p className={styles.line}>Not in your project folder yet</p>
      {clonePath}
      {pushFailure !== undefined && <p className={styles.detail}>{pushFailure}</p>}
      <div className={styles.actions}>
        <Button variant="primary" disabled={busy} onClick={() => void act({ type: 'push' })}>Push to project folder</Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  )
}

const SETUP_STATUS: Record<SetupRecord['status'], string> = { running: 'running…', ok: 'done', failed: 'failed' }

function Setup({ setup }: { setup: SetupRecord }) {
  return (
    <div className={styles.setup}>
      <p className={styles.line}>
        <span className={styles.mono}>{`Setup: ${setup.command}`}</span> <Chip>{SETUP_STATUS[setup.status]}</Chip>
      </p>
      {setup.output !== '' && (
        <details>
          <summary className={styles.muted}>Output</summary>
          <pre className={styles.output}>{setup.output}</pre>
        </details>
      )}
    </div>
  )
}

/** What you can do with the feature as a whole now. Only offers what the server accepts in this state. */
function FeatureActions({ feature }: { feature: FeatureView }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const homeDir = useSennit((s) => s.homeDir)
  const [confirmReplan, setConfirmReplan] = useState(false)
  const { phase, blocked, paused, assessor } = feature
  const planningOrReview = phase === 'planning' || phase === 'plan_review'
  // The question belongs to the phase it was asked in: once the phase moves on, Replace would only be refused.
  useEffect(() => setConfirmReplan(false), [phase])
  const asking = confirmReplan && planningOrReview

  const replan = () => {
    if (feature.tasksEdited) setConfirmReplan(true)
    else void act({ type: 'replan' })
  }
  const replace = async () => {
    if (await act({ type: 'replan', confirmReplace: true })) setConfirmReplan(false)
  }

  const retryBlocked = blocked !== undefined && blocked.reason !== 'started_in_worktree' && (phase === 'preparing' || phase === 'planning')
  const assessorFailed = assessor?.status === 'failed' && blocked?.reason !== 'started_in_worktree'
  const buttons = [
    phase === 'requirements' && (
      <Button key="plan" variant="primary" disabled={busy || feature.specVersion === 0} onClick={() => void act({ type: 'plan_it' })}>
        Plan it
      </Button>
    ),
    planningOrReview && !asking && <Button key="replan" disabled={busy} onClick={replan}>Re-plan</Button>,
    planningOrReview && (
      <Button key="back" disabled={busy} onClick={() => void act({ type: 'back_to_requirements' })}>Back to requirements</Button>
    ),
    (phase === 'planning' || phase === 'running') && !paused && (
      <Button key="pause" disabled={busy} onClick={() => void act({ type: 'pause' })}>Pause</Button>
    ),
    paused && <Button key="resume" variant="primary" disabled={busy} onClick={() => void act({ type: 'resume' })}>Resume</Button>,
    retryBlocked && (
      <Button key="retry" variant="primary" disabled={busy} onClick={() => void act({ type: 'retry' })}>Retry</Button>
    ),
    blocked && blocked.reason !== 'started_in_worktree' && phase === 'preparing' && blocked.retry === 'setup' && (
      <Button key="continue" disabled={busy} onClick={() => void act({ type: 'continue_anyway' })}>Continue anyway</Button>
    ),
    // Retry goes to the feature's own block first, so the assessment's Retry waits until that is cleared.
    assessorFailed && !retryBlocked && (
      <Button key="retry-assessment" variant="primary" disabled={busy} onClick={() => void act({ type: 'retry' })}>Retry assessment</Button>
    ),
    assessorFailed && (
      <Button key="dismiss-assessment" disabled={busy} onClick={() => void act({ type: 'dismiss_assessor' })}>Dismiss</Button>
    ),
    blocked?.reason === 'stopped_without_finishing' && (
      <Button key="nudge" disabled={busy} onClick={() => void act({ type: 'nudge' })}>Nudge</Button>
    ),
  ].filter(Boolean)

  const location = feature.clone ?? feature.worktree
  const done = phase === 'done' ? feature.tasks : undefined
  const skipped = done?.filter((t) => t.status === 'skipped').length ?? 0

  return (
    <div className={styles.section}>
      {paused && <p className={styles.line}>Paused</p>}
      {blocked && (
        <div className={styles.need}>
          <p className={styles.line}>{`Needs you: ${REASON_LABEL[blocked.reason]}`}</p>
          {blocked.detail && <p className={styles.detail}>{blocked.detail}</p>}
        </div>
      )}
      {(assessor?.status === 'starting' || assessor?.status === 'running') && (
        <p className={styles.muted}>
          {'Checking changes from other features… '}
          {assessor.sessionId && (
            <button type="button" className={styles.link} onClick={() => openFromPanel(feature.id, { kind: 'session', sessionId: assessor.sessionId! })}>Assessment</button>
          )}
        </p>
      )}
      {assessor?.status === 'failed' && (
        <div className={styles.need}>
          <p className={styles.line}>{`Needs you: ${REASON_LABEL.assessor_failed}`}</p>
          {assessor.error && <p className={styles.detail}>{assessor.error}</p>}
        </div>
      )}
      {feature.setup && <Setup setup={feature.setup} />}
      {done && location && (
        <div>
          <p className={styles.line}>
            {skipped === 0
              ? `Branch ${location.branch} has all ${done.length} tasks approved.`
              : `Branch ${location.branch} has all ${done.length} tasks done (${skipped} skipped).`}
          </p>
          <p className={`${styles.muted} ${styles.mono}`} title={location.path}>{displayPath(location.path, homeDir)}</p>
          {pushPending(feature) && <p className={styles.muted}>The latest approved work is only in Sennit&apos;s clone so far.</p>}
        </div>
      )}
      {asking && (
        <div className={styles.confirm}>
          <p className={styles.line}>You've edited the tasks. Replace them with a new plan?</p>
          <div className={styles.actions}>
            <Button variant="primary" disabled={busy} onClick={() => void replace()}>Replace</Button>
            <Button disabled={busy} onClick={() => setConfirmReplan(false)}>Keep mine</Button>
          </div>
        </div>
      )}
      {buttons.length > 0 && <div className={styles.actions}>{buttons}</div>}
      {phase === 'requirements' && feature.specVersion === 0 && <p className={styles.muted}>Claude saves a spec first</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  )
}

/**
 * One row per task, by order. In plan review the editor takes its place; in preparing and running, Edit tasks (or a
 * stuck task's Edit task) opens the editor until you close it.
 */
function TaskList({ feature }: { feature: FeatureView }) {
  const [editing, setEditing] = useState<{ taskId?: string } | null>(null)
  const tasks = [...feature.tasks].sort((a, b) => a.order - b.order)
  const canEdit = feature.phase === 'preparing' || feature.phase === 'running'
  if (feature.phase === 'plan_review') return <TaskEditor feature={feature} />
  if (canEdit && editing) return <TaskEditor feature={feature} focusTaskId={editing.taskId} onClose={() => setEditing(null)} />
  if (tasks.length === 0) return null
  const edit = canEdit ? (taskId?: string) => setEditing({ taskId }) : undefined
  return (
    <div className={styles.section}>
      {edit && (
        <div className={styles.actions}>
          <Button onClick={() => edit()}>Edit tasks</Button>
        </div>
      )}
      <ul className={styles.tasks} aria-label="Task list">
        {tasks.map((t, i) => <TaskRow key={t.id} feature={feature} task={t} index={i + 1} onEdit={edit} />)}
      </ul>
    </div>
  )
}

/** Calls Claude made that no task row shows: not about a task, or about one that is gone. */
function Calls({ feature }: { feature: FeatureView }) {
  const ids = new Set(feature.tasks.map((t) => t.id))
  const calls = (feature.calls ?? []).filter((c) => c.taskId === undefined || !ids.has(c.taskId))
  if (calls.length === 0) return null
  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>Calls made</h3>
      {calls.map((c) => <CallLine key={c.id} feature={feature} call={c} />)}
    </div>
  )
}

/** Messages from other features that the next session will get. */
function Inbound({ feature }: { feature: FeatureView }) {
  const features = useSennit((s) => s.features)
  const projects = useSennit((s) => s.projects)
  const { phase, inbound } = feature
  if (inbound.length === 0 || (phase !== 'requirements' && phase !== 'planning' && phase !== 'plan_review')) return null
  const sender = (featureId: string, title: string) => {
    const other = features[featureId]
    return other ? otherName(feature, other, projects) : title
  }
  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>From other features</h3>
      {inbound.map((m) => <p key={m.id}className={styles.muted}>{inboundLine(m, sender(m.from.featureId, m.from.title))}</p>)}
      {phase === 'plan_review' && <p className={styles.muted}>Re-plan if these change the plan.</p>}
    </div>
  )
}

function Landing({ feature }: { feature: FeatureView }) {
  const features = useSennit((s) => s.features)
  const projects = useSennit((s) => s.projects)
  if (feature.landing.length === 0) return null
  return (
    <div className={styles.section}>
      <h3 className={styles.heading}>Before you land</h3>
      <div className={styles.landing}>
        {feature.landing.map((note, i) => <p key={i} className={styles.landingNote}>{landingLine(note, feature, features, projects)}</p>)}
      </div>
    </div>
  )
}

function ChatLinks({ feature }: { feature: FeatureView }) {
  const planner = feature.planningSessionIds[feature.planningSessionIds.length - 1]
  const assessments = feature.assessorSessionIds ?? []
  if (!feature.requirementsSessionId && !planner && assessments.length === 0) return null
  const open = (sessionId: string) => openFromPanel(feature.id, { kind: 'session', sessionId })
  return (
    <div className={styles.links}>
      {feature.requirementsSessionId && (
        <button type="button" className={styles.link} onClick={() => open(feature.requirementsSessionId!)}>Requirements chat</button>
      )}
      {planner && <button type="button" className={styles.link} onClick={() => open(planner)}>Planning chat</button>}
      {assessments.map((id, i) => (
        <button key={id} type="button" className={styles.link} onClick={() => open(id)}>{assessments.length > 1 ? `Assessment ${i + 1}` : 'Assessment'}</button>
      ))}
    </div>
  )
}

/** The request an inbox card's Edit… opened, while it is still waiting. One that has gone is cleared. */
function Request({ feature }: { feature: FeatureView }) {
  const askEdit = useSennit((s) => s.askEdit)
  const ask = askEdit?.featureId === feature.id ? (feature.asks ?? []).find((a) => a.id === askEdit.askId) : undefined
  const gone = askEdit?.featureId === feature.id && (ask === undefined || ask.kind !== 'task_request')
  useEffect(() => {
    if (gone) useSennit.setState({ askEdit: null })
  }, [gone])
  if (!ask || ask.kind !== 'task_request') return null
  return <RequestEditor key={ask.id} feature={feature} ask={ask} onClose={() => useSennit.setState({ askEdit: null })} />
}

/** The right of the feature view: where the feature is, what you can do with it, and its tasks. */
export function TaskPanel({ feature }: { feature: FeatureView }) {
  const panelOpen = useSennit((s) => s.panelOpen)
  return (
    <aside className={screenStyles.panel} aria-label="Tasks" data-open={panelOpen}>
      <div className={styles.body}>
        <h2 className={screenStyles.panelTitle}>{feature.title}</h2>
        <Stages feature={feature} />
        <Strip feature={feature} />
        <TopLinks feature={feature} />
        <PushStatus feature={feature} />
        <FeatureActions feature={feature} />
        <Request feature={feature} />
        <TaskList feature={feature} />
        <Calls feature={feature} />
        <Inbound feature={feature} />
        <Landing feature={feature} />
        <ChatLinks feature={feature} />
        <DeleteFeature feature={feature} />
      </div>
    </aside>
  )
}
