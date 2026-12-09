import { useState } from 'react'
import type { FormEvent } from 'react'
import type { ProjectInfo } from '../../../../shared/types.ts'
import type { FeatureView } from '../../../../shared/workflow.ts'
import { errorMessage, post } from '../../api.ts'
import { showFeature } from '../../featureActions.ts'
import { handleServerEvent } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import styles from '../forms.module.css'

export function NewFeatureForm({ project, onDone }: { project: ProjectInfo; onDone: () => void }) {
  const [title, setTitle] = useState('')
  const [start, setStart] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (title.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      const view = await post<FeatureView>(`/api/projects/${encodeURIComponent(project.id)}/features`, {
        title: title.trim(),
        ...(start.trim() ? { start: start.trim() } : {}),
      })
      handleServerEvent({ type: 'feature.updated', feature: view })
      showFeature(view.id)
      onDone()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)}>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <label>
        What do you want?
        <textarea rows={3} value={start} placeholder="Describe it, or paste a ticket" onChange={(e) => setStart(e.target.value)} />
      </label>
      <div className={styles.row}>
        <Button variant="primary" type="submit" disabled={busy || title.trim() === ''}>Start</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </form>
  )
}
