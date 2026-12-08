import { useState } from 'react'
import type { ProjectInfo, SessionSummary } from '../../../shared/types.ts'
import { displayPath } from '../format.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import { NewSessionForm } from './NewSessionForm.tsx'
import { SessionRow } from './SessionRow.tsx'
import styles from './StreamList.module.css'

const newestFirst = (a: SessionSummary, b: SessionSummary) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt)

export function ProjectGroup({ project, sessions }: { project: ProjectInfo; sessions: SessionSummary[] }) {
  const [creating, setCreating] = useState(false)
  const homeDir = useSennit((s) => s.homeDir)
  return (
    <section className={styles.project} role="group" aria-label={project.name}>
      <h3 className={styles.projectName}>{project.name}</h3>
      <span className={styles.projectPath} title={project.path}>{displayPath(project.path, homeDir)}</span>
      <ul className={styles.sessions}>
        {[...sessions].sort(newestFirst).map((s) => (
          <SessionRow key={s.id} session={s} />
        ))}
      </ul>
      {creating ? (
        <NewSessionForm project={project} onDone={() => setCreating(false)} />
      ) : (
        <Button variant="plain" className={styles.newSession} onClick={() => setCreating(true)}>
          New session
        </Button>
      )}
    </section>
  )
}
