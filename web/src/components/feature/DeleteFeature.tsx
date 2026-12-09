import { useId, useState } from 'react'
import type { FeatureView } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { displayPath } from '../../format.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import styles from './TaskPanel.module.css'

/** Delete the feature, from the bottom of its task panel: a question first, then the server's answer. */
export function DeleteFeature({ feature }: { feature: FeatureView }) {
  const homeDir = useSennit((s) => s.homeDir)
  const [asking, setAsking] = useState(false)
  const [removeWorktree, setRemoveWorktree] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const checkId = useId()
  const { worktree } = feature

  const close = () => {
    setAsking(false)
    setError(null)
    setRemoveWorktree(true)
  }

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ worktreeError?: string } | undefined>(`/api/features/${encodeURIComponent(feature.id)}/delete`, {
        removeWorktree: worktree !== undefined && removeWorktree,
      })
      // The feature is gone (its removal event clears the selection); only the leftover worktree needs saying.
      if (res?.worktreeError) useSennit.setState({ featureNotice: res.worktreeError })
    } catch (err) {
      setError(api.errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (!asking) {
    return (
      <div className={styles.actions}>
        <Button onClick={() => setAsking(true)}>Delete feature…</Button>
      </div>
    )
  }

  return (
    <div className={styles.confirm}>
      <p className={styles.line}>{`Delete “${feature.title}”? Its spec, tasks and reviews are deleted.`}</p>
      {worktree && (
        <>
          <label htmlFor={checkId} className={styles.line}>
            <input id={checkId} type="checkbox" checked={removeWorktree} disabled={busy} onChange={(e) => setRemoveWorktree(e.target.checked)} />
            {' '}
            <span>{`Also remove its worktree at ${displayPath(worktree.path, homeDir)}`}</span>
          </label>
          <p className={styles.muted}>{`The branch ${worktree.branch} is kept: it holds the work.`}</p>
        </>
      )}
      <div className={styles.actions}>
        <Button variant="primary" disabled={busy} onClick={() => void remove()}>Delete</Button>
        <Button disabled={busy} onClick={close}>Cancel</Button>
      </div>
      {error && <p className={`${styles.error} ${styles.lines}`} role="alert">{error}</p>}
    </div>
  )
}
