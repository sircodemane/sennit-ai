import { useSennit } from '../store.ts'
import { AddProject } from './AddProject.tsx'
import { ProjectGroup } from './ProjectGroup.tsx'
import { QuitButton } from './QuitButton.tsx'

/** The left region: projects in the order added, each with its sessions, plus settings, Quit and Add project. */
export function StreamList() {
  const projects = useSennit((s) => s.projects)
  const sessions = useSennit((s) => s.sessions)
  return (
    <aside className="rail" aria-label="Streams">
      <div className="row rail-header">
        <h2 className="region-title grow">Streams</h2>
        <button className="icon-button" aria-label="Settings" title="Settings" onClick={() => useSennit.setState({ view: 'settings' })}>
          ⚙
        </button>
        <QuitButton />
      </div>
      {projects.length === 0 && <p className="muted">No projects yet.</p>}
      {projects.map((p) => (
        <ProjectGroup key={p.id} project={p} sessions={Object.values(sessions).filter((s) => s.projectId === p.id)} />
      ))}
      <AddProject />
    </aside>
  )
}
