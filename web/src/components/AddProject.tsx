import { useState } from 'react'
import type { FormEvent } from 'react'
import { errorMessage, post } from '../api.ts'
import { Button } from '../ui/Button.tsx'
import styles from './forms.module.css'

export function AddProject() {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!open) {
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        <span aria-hidden="true">+ </span>Add project
      </Button>
    )
  }

  const close = () => {
    setOpen(false)
    setPath('')
    setError(null)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (path.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      await post('/api/projects', { path: path.trim() })
      close()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)}>
      <input aria-label="Project folder" placeholder="Folder path" value={path} onChange={(e) => setPath(e.target.value)} autoFocus />
      <div className={styles.row}>
        <Button variant="primary" type="submit" disabled={busy}>Add</Button>
        <Button onClick={close}>Cancel</Button>
      </div>
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </form>
  )
}
