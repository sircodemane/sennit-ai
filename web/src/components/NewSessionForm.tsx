import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { ModelInfo, NewSessionRequest, PermissionMode, ProjectInfo, SessionSummary } from '../../../shared/types.ts'
import { PERMISSION_MODE_INFO, PERMISSION_MODES } from '../../../shared/types.ts'
import { errorMessage, get, post } from '../api.ts'
import { selectSession } from '../sessionActions.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import styles from './forms.module.css'

type Worktree = { path: string; branch?: string }

const FALLBACK_MODELS: ModelInfo[] = ['default', 'opus', 'sonnet', 'haiku'].map((value) => ({ value, displayName: value }))
const MODES = PERMISSION_MODES.filter((m) => (m as string) !== 'bypassPermissions')

export function NewSessionForm({ project, onDone }: { project: ProjectInfo; onDone: () => void }) {
  const settings = useSennit((s) => s.settings)
  const defaults = settings?.defaults[project.id]
  const cached = settings?.cache.models
  const initialModel = defaults?.model ?? 'default'
  const models = cached && cached.length > 0 ? cached : FALLBACK_MODELS
  const modelOptions = models.some((m) => m.value === initialModel) ? models : [...models, { value: initialModel, displayName: initialModel }]

  const [worktrees, setWorktrees] = useState<Worktree[]>([{ path: project.path }])
  const [cwd, setCwd] = useState(project.path)
  const [model, setModel] = useState(initialModel)
  const [effort, setEffort] = useState(defaults?.effort ?? '')
  const [mode, setMode] = useState<PermissionMode>(defaults && MODES.includes(defaults.permissionMode) ? defaults.permissionMode : 'default')
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const modeHelpId = useId()

  useEffect(() => {
    let current = true
    get<Worktree[]>(`/api/projects/${encodeURIComponent(project.id)}/worktrees`)
      .then((list) => current && list.length > 0 && setWorktrees(list))
      .catch((err: unknown) => current && setError(`Could not list folders: ${errorMessage(err)}`))
    return () => {
      current = false
    }
  }, [project.id])

  const levels = modelOptions.find((m) => m.value === model)?.supportedEffortLevels ?? []
  const chosenEffort = levels.includes(effort) ? effort : ''

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const request: NewSessionRequest = {
      projectId: project.id, cwd, model, permissionMode: mode,
      ...(chosenEffort ? { effort: chosenEffort } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
    }
    try {
      const created = await post<SessionSummary>('/api/sessions', request)
      // The server broadcasts the session too; make sure it is known before it is selected.
      useSennit.setState((s) => (created.id in s.sessions ? {} : { sessions: { ...s.sessions, [created.id]: created } }))
      selectSession(created.id)
      onDone()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)}>
      <label>
        Working folder
        <select value={cwd} onChange={(e) => setCwd(e.target.value)}>
          {worktrees.map((w) => (
            <option key={w.path} value={w.path}>{w.branch ? `${w.path} (${w.branch})` : w.path}</option>
          ))}
        </select>
      </label>
      <label>
        Model
        <select
          value={model}
          onChange={(e) => {
            setModel(e.target.value)
            if (!modelOptions.find((m) => m.value === e.target.value)?.supportedEffortLevels?.includes(effort)) setEffort('')
          }}
        >
          {modelOptions.map((m) => (
            <option key={m.value} value={m.value}>{m.displayName}</option>
          ))}
        </select>
      </label>
      {levels.length > 0 && (
        <label>
          Effort
          <select value={chosenEffort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">Model default</option>
            {levels.map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </select>
        </label>
      )}
      <div className={styles.field}>
        <label>
          Permission mode
          <select value={mode} aria-describedby={modeHelpId} onChange={(e) => setMode(e.target.value as PermissionMode)}>
            {MODES.map((m) => (
              <option key={m} value={m}>{`${PERMISSION_MODE_INFO[m].label} (${m})`}</option>
            ))}
          </select>
        </label>
        <p id={modeHelpId} className={styles.help}>
          {PERMISSION_MODE_INFO[mode].description} Sennit's gates still ask in every mode.
        </p>
      </div>
      <label>
        First prompt (optional)
        <textarea rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <div className={styles.row}>
        <Button variant="primary" type="submit" disabled={busy}>Start session</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
      {error !== null && <div role="alert" className={styles.error}>{error}</div>}
    </form>
  )
}
