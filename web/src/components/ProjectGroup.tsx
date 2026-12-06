import { useState } from 'react'
import type { ProjectInfo, SessionSummary } from '../../../shared/types.ts'
import { NewSessionForm } from './NewSessionForm.tsx'
import { SessionRow } from './SessionRow.tsx'

const newestFirst = (a: SessionSummary, b: SessionSummary) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt)

export function ProjectGroup({ project, sessions }: { project: ProjectInfo; sessions: SessionSummary[] }) {
  const [creating, setCreating] = useState(false)
  return (
    <section className="project" role="group" aria-label={project.name}>
      <h3 className="project-name" title={project.path}>{project.name}</h3>
      <ul className="sessions">
        {[...sessions].sort(newestFirst).map((s) => (
          <SessionRow key={s.id} session={s} />
        ))}
      </ul>
      {creating ? (
        <NewSessionForm project={project} onDone={() => setCreating(false)} />
      ) : (
        <button className="link-button" onClick={() => setCreating(true)}>
          New session
        </button>
      )}
    </section>
  )
}
