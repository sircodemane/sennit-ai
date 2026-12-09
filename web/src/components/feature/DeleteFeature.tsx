import { useEffect, useId, useState } from 'react'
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
  const [removeClone, setRemoveClone] = useState(true)
  const [unpushed, setUnpushed] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const checkId = useId()
  const { clone, worktree } = feature

  const close = () => {
    setAsking(false)
    setError(null)
    setRemoveClone(true)
  }

  // Count what deleting the clone would lose, each time the dialog opens.
  useEffect(() => {
    if (!asking || !clone) return
    let current = true
    setUnpushed(0)
    api.get<{ count: number }>(`/api/features/${encodeURIComponent(feature.id)}/unpushed`)
      .then((r) => current && setUnpushed(r.count))
      .catch(() => undefined)
    return () => { current = false }
  }, [asking, clone, feature.id])

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ cloneError?: string } | undefined>(`/api/features/${encodeURIComponent(feature.id)}/delete`, {
        removeClone: clone !== undefined && removeClone,
      })
      // The feature is gone (its removal event clears the selection); only a clone left behind needs saying.
      if (res?.cloneError) useSennit.setState({ featureNotice: res.cloneError })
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
      {clone && (
        <>
          {unpushed > 0 && (
            <p className={styles.error}>
              {`${unpushed} commit${unpushed === 1 ? '' : 's'} in the clone ${unpushed === 1 ? "isn't" : "aren't"} in your project folder. Deleting the clone loses ${unpushed === 1 ? 'it' : 'them'}.`}
            </p>
          )}
          <label htmlFor={checkId} className={styles.line}>
            <input id={checkId} type="checkbox" checked={removeClone} disabled={busy} onChange={(e) => setRemoveClone(e.target.checked)} />
            {' '}
            <span>{`Also delete its clone at ${displayPath(clone.path, homeDir)}`}</span>
          </label>
          <p className={styles.muted}>{`The branch ${clone.branch} in your project folder is kept.`}</p>
        </>
      )}
      {!clone && worktree && (
        <p className={styles.muted}>{`Its worktree at ${worktree.path} is left as it is; remove it with git worktree remove.`}</p>
      )}
      <div className={styles.actions}>
        <Button variant="primary" disabled={busy} onClick={() => void remove()}>Delete</Button>
        <Button disabled={busy} onClick={close}>Cancel</Button>
      </div>
      {error && <p className={`${styles.error} ${styles.lines}`} role="alert">{error}</p>}
    </div>
  )
}
