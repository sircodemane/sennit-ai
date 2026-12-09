import { useCallback, useEffect, useState } from 'react'
import type { FeatureView } from '../../../../shared/workflow.ts'
import { ApiError, errorMessage, get } from '../../api.ts'
import { chatSessionFor, showFeature } from '../../featureActions.ts'
import { planMarkdown, sessionHeading, taskNumber } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import type { ReviewTab } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { Composer } from '../Composer.tsx'
import { Conversation } from '../Conversation.tsx'
import { Markdown } from '../Markdown.tsx'
import { DiffView } from './DiffView.tsx'
import styles from './FeatureScreen.module.css'
import { ReviewList } from './ReviewList.tsx'

type SpecState = { loading: true } | { loading: false; version: number; markdown: string } | { loading: false; missing: true } | { loading: false; error: string }

function SpecPane({ feature }: { feature: FeatureView }) {
  const [spec, setSpec] = useState<SpecState>({ loading: true })
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    let stale = false
    setSpec({ loading: true })
    get<{ version: number; markdown: string }>(`/api/features/${encodeURIComponent(feature.id)}/spec`).then(
      (r) => !stale && setSpec({ loading: false, version: r.version, markdown: r.markdown }),
      (err: unknown) => {
        if (stale) return
        setSpec(err instanceof ApiError && err.status === 404 ? { loading: false, missing: true } : { loading: false, error: errorMessage(err) })
      },
    )
    return () => {
      stale = true
    }
  }, [feature.id, feature.specVersion, attempt])

  if (spec.loading) return <div className={styles.status}>Loading…</div>
  if ('missing' in spec) return <div className={styles.status}>No spec yet.</div>
  if ('error' in spec) {
    return (
      <div className={styles.status} role="alert">
        <p className={styles.errorText}>{spec.error}</p>
        <Button onClick={retry}>Try again</Button>
      </div>
    )
  }
  return (
    <div className={styles.doc}>
      <h2 className={styles.docTitle}>{`Spec (version ${spec.version})`}</h2>
      <Markdown text={spec.markdown} />
    </div>
  )
}

/** The left pane of the feature view: the chat, the spec or the plan. */
export function FeatureLeft({ feature }: { feature: FeatureView }) {
  const pane = useSennit((s) => s.featurePane)
  const chat = chatSessionFor(feature, pane)
  const tag = useSennit((s) => (chat ? s.sessions[chat]?.workflow : undefined))
  const gone = useSennit((s) => pane.kind === 'session' && !(pane.sessionId in s.sessions))

  switch (pane.kind) {
    case 'live':
    case 'session':
      if (gone) {
        return (
          <div className={styles.status}>
            <p>This session is gone.</p>
            <Button onClick={() => showFeature(feature.id)}>Follow the feature</Button>
          </div>
        )
      }
      if (chat === undefined) return <div className={styles.status}>Starting…</div>
      return (
        <Conversation heading={sessionHeading(feature, tag, chat === feature.live?.sessionId)}>
          <Composer />
        </Conversation>
      )
    case 'spec':
      return <SpecPane feature={feature} />
    case 'plan':
      return (
        <div className={styles.doc}>
          <h2 className={styles.docTitle}>Plan</h2>
          <Markdown text={planMarkdown(feature.tasks)} />
        </div>
      )
    case 'task':
      return <TaskReview feature={feature} taskId={pane.taskId} tab={pane.tab} />
  }
}

const TABS: { tab: ReviewTab; label: string }[] = [
  { tab: 'diff', label: 'Diff' },
  { tab: 'implementer', label: 'Implementer' },
  { tab: 'review', label: 'Agent review' },
]

/** One task's review: its diff, its implementer chat and the agent review rounds. */
function TaskReview({ feature, taskId, tab }: { feature: FeatureView; taskId: string; tab: ReviewTab }) {
  const t = feature.tasks.find((x) => x.id === taskId)
  const chat = chatSessionFor(feature, { kind: 'task', taskId, tab })
  const tag = useSennit((s) => (chat ? s.sessions[chat]?.workflow : undefined))
  if (!t) return <div className={styles.status}>This task no longer exists.</div>
  const version = `${t.status}:${t.sessions.length}:${t.endCommit ?? ''}`
  return (
    <div className={styles.review}>
      <h2 className={styles.docTitle}>{`Task ${taskNumber(feature, taskId)} · ${t.title}`}</h2>
      <div role="tablist" className={styles.tabs}>
        {TABS.map((x) => (
          <button
            key={x.tab}
            type="button"
            role="tab"
            aria-selected={tab === x.tab}
            className={styles.tab}
            onClick={() => showFeature(feature.id, { kind: 'task', taskId, tab: x.tab })}
          >
            {x.label}
          </button>
        ))}
      </div>
      {tab === 'diff' && <DiffView featureId={feature.id} taskId={taskId} version={version} />}
      {tab === 'review' && <ReviewList featureId={feature.id} taskId={taskId} version={version} />}
      {tab === 'implementer' &&
        (chat === undefined ? (
          <div className={styles.status}>No implementer session yet.</div>
        ) : (
          <Conversation heading={sessionHeading(feature, tag, chat === feature.live?.sessionId)}>
            <Composer />
          </Conversation>
        ))}
    </div>
  )
}
