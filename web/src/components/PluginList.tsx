import { useState } from 'react'
import type { FormEvent } from 'react'
import { errorMessage } from '../api.ts'
import { newPlugin, openPluginOnItsOwn } from '../pluginActions.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import { ErrorLine } from '../ui/ErrorLine.tsx'
import forms from './forms.module.css'
import styles from './StreamList.module.css'

/** The "Plugins" section of the left region: a row per plugin, and + New plugin. */
export function PluginList() {
  const plugins = useSennit((s) => s.plugins)
  const openId = useSennit((s) => s.openPlugin?.pluginId ?? null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setAdding(false)
    setName('')
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (name.trim() === '') return
    const { sessions, selectedSessionId, projects } = useSennit.getState()
    const projectId = (selectedSessionId !== null ? sessions[selectedSessionId]?.projectId : undefined) ?? projects[0]?.id
    if (projectId === undefined) {
      setError('Add a project first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await newPlugin(name.trim(), projectId)
      close()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.project} aria-label="Plugins">
      <h3 className={styles.projectName}>Plugins</h3>
      <ul className={styles.sessions}>
        {Object.values(plugins).map((p) => (
          <li key={p.id}>
            <button type="button" className={styles.pluginRow} aria-current={p.id === openId} onClick={() => openPluginOnItsOwn(p.id)}>
              <span className={styles.pluginName}>{p.name}</span>
              {p.abilitiesChanged && (
                <span className={styles.pluginMark} role="img" aria-label="Abilities changed" title="Abilities changed">
                  ●
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {adding ? (
        <form className={forms.form} onSubmit={(e) => void submit(e)}>
          <input aria-label="Plugin name" placeholder="Plugin name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <div className={forms.row}>
            <Button variant="primary" type="submit" disabled={busy}>Create</Button>
            <Button onClick={close}>Cancel</Button>
          </div>
        </form>
      ) : (
        <Button variant="outline" className={styles.newSession} onClick={() => setAdding(true)}>
          <span aria-hidden="true">+ </span>New plugin
        </Button>
      )}
      {error !== null && <ErrorLine message={error} onDismiss={() => setError(null)} className={styles.projectError} />}
    </section>
  )
}
