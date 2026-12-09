import { useState } from 'react'
import type { FormEvent } from 'react'
import type { ProjectInfo, SessionSummary } from '../../../shared/types.ts'
import { errorMessage, post } from '../api.ts'
import { displayPath } from '../format.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import type { FeatureView } from '../../../shared/workflow.ts'
import { FeatureRow } from './feature/FeatureRow.tsx'
import { NewFeatureForm } from './feature/NewFeatureForm.tsx'
import { NewSessionForm } from './NewSessionForm.tsx'
import { SessionRow } from './SessionRow.tsx'
import styles from './StreamList.module.css'

const newestFirst = (a: SessionSummary, b: SessionSummary) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt)
const featuresNewestFirst = (a: FeatureView, b: FeatureView) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)

/** What deleting a project takes with it, as the confirmation says it. */
export function deleteQuestion(name: string, sessions: number): string {
  if (sessions === 0) return `Delete project ${name}? Files in the folder are not touched.`
  const count = sessions === 1 ? '1 session' : `${sessions} sessions`
  return `Delete project ${name}? Its ${count} will be deleted too. Files in the folder are not touched, and Claude's own conversation history stays.`
}

type Mode = 'view' | 'menu' | 'rename' | 'delete'

/** The project's name and path, with a ⋯ menu to rename or delete it, like a session row's. */
function ProjectHeader({ project, sessions }: { project: ProjectInfo; sessions: number }) {
  const homeDir = useSennit((s) => s.homeDir)
  const [mode, setMode] = useState<Mode>('view')
  const [name, setName] = useState(project.name)
  const [error, setError] = useState<string | null>(null)

  const act = async (path: string, body: unknown) => {
    setError(null)
    try {
      await post(`/api/projects/${encodeURIComponent(project.id)}/${path}`, body)
      setMode('view')
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const rename = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim() !== '') void act('rename', { name: name.trim() })
  }

  return (
    <div className={styles.projectHeader}>
      {mode === 'rename' ? (
        <form className={styles.projectRename} onSubmit={rename}>
          <input aria-label="Project name" value={name} onChange={(e) => setName(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Escape' && setMode('view')} />
        </form>
      ) : (
        <h3 className={styles.projectName}>{project.name}</h3>
      )}
      <button className={styles.projectMenuButton} aria-label={`Menu for ${project.name}`} aria-expanded={mode === 'menu'} onClick={() => setMode(mode === 'menu' ? 'view' : 'menu')}>
        ⋯
      </button>
      <span className={styles.projectPath} title={project.path}>{displayPath(project.path, homeDir)}</span>
      {mode === 'menu' && (
        <div className={styles.projectActions}>
          <Button onClick={() => { setName(project.name); setMode('rename') }}>Rename</Button>
          <Button onClick={() => setMode('delete')}>Delete</Button>
        </div>
      )}
      {mode === 'delete' && (
        <div className={styles.projectActions}>
          <span>{deleteQuestion(project.name, sessions)}</span>
          <Button variant="primary" onClick={() => void act('delete', {})}>Yes</Button>
          <Button onClick={() => setMode('view')}>No</Button>
        </div>
      )}
      {error !== null && <div role="alert" className={styles.projectError}>{error}</div>}
    </div>
  )
}

export function ProjectGroup({ project, sessions, features }: { project: ProjectInfo; sessions: SessionSummary[]; features: FeatureView[] }) {
  const [creating, setCreating] = useState<'session' | 'feature' | null>(null)
  const done = () => setCreating(null)
  return (
    <section className={styles.project} role="group" aria-label={project.name}>
      <ProjectHeader project={project} sessions={sessions.length} />
      <ul className={styles.sessions}>
        {[...features].sort(featuresNewestFirst).map((f) => (
          <FeatureRow key={f.id} feature={f} />
        ))}
        {[...sessions].sort(newestFirst).map((s) => (
          <SessionRow key={s.id} session={s} />
        ))}
      </ul>
      {creating === 'session' && <NewSessionForm project={project} onDone={done} />}
      {creating === 'feature' && <NewFeatureForm project={project} onDone={done} />}
      {creating === null && (
        <>
          <Button variant="outline" className={styles.newSession} onClick={() => setCreating('session')}>
            <span aria-hidden="true">+ </span>New session
          </Button>
          <Button variant="outline" className={styles.newSession} onClick={() => setCreating('feature')}>
            <span aria-hidden="true">+ </span>New feature
          </Button>
        </>
      )}
    </section>
  )
}
