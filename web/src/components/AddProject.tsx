import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { errorMessage, get, post } from '../api.ts'
import { Button } from '../ui/Button.tsx'
import styles from './forms.module.css'

export function AddProject() {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Whether Sennit's server can open the OS folder dialog; asked each time the form opens. A failed check hides Browse….
  const [canBrowse, setCanBrowse] = useState(false)
  const [picking, setPicking] = useState(false)
  // Bumped when the form closes: a pick that lands after that belongs to a form that is gone.
  const opening = useRef(0)
  // `picking` as of now, not as of this render: Add's close() runs after its own await.
  const pickInFlight = useRef(false)

  useEffect(() => {
    if (!open) return
    let live = true
    get<{ available: boolean }>('/api/pick-folder').then(
      (r) => { if (live) setCanBrowse(r.available === true) },
      () => { if (live) setCanBrowse(false) },
    )
    return () => { live = false }
  }, [open])

  if (!open) {
    return (
      <Button variant="outline" onClick={() => setOpen(true)}>
        <span aria-hidden="true">+ </span>Add project
      </Button>
    )
  }

  const close = () => {
    // The dialog is the server's: closing the form closes it too, and the waiting pick comes back as a cancel.
    if (pickInFlight.current) void post('/api/pick-folder/close').catch(() => {})
    opening.current++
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

  // The dialog runs on the server's machine; the request waits while it is open. The pick only fills the box.
  const browse = async () => {
    const mine = opening.current
    pickInFlight.current = true
    setPicking(true)
    setError(null)
    try {
      const start = path.trim()
      const r = await post<{ path?: string; cancelled?: true }>('/api/pick-folder', start === '' ? {} : { start })
      if (mine === opening.current && r.path !== undefined) setPath(r.path)
    } catch (err) {
      if (mine === opening.current) setError(errorMessage(err))
    } finally {
      pickInFlight.current = false
      setPicking(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)}>
      <input aria-label="Project folder" placeholder="Folder path" value={path} onChange={(e) => setPath(e.target.value)} autoFocus />
      <div className={styles.row}>
        <Button variant="primary" type="submit" disabled={busy}>Add</Button>
        {canBrowse && (
          <Button onClick={() => void browse()} disabled={picking}>
            Browse…
          </Button>
        )}
        <Button onClick={close}>Cancel</Button>
      </div>
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </form>
  )
}
