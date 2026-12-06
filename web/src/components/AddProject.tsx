import { useState } from 'react'
import type { FormEvent } from 'react'
import { post } from '../api.ts'

export function AddProject() {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!open) {
    return (
      <button className="link-button" onClick={() => setOpen(true)}>
        Add project
      </button>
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
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="inline-form" onSubmit={(e) => void submit(e)}>
      <input aria-label="Project folder" placeholder="Folder path" value={path} onChange={(e) => setPath(e.target.value)} autoFocus />
      <div className="row">
        <button type="submit" disabled={busy}>Add</button>
        <button type="button" onClick={close}>Cancel</button>
      </div>
      {error !== null && <div role="alert" className="error-text">{error}</div>}
    </form>
  )
}
