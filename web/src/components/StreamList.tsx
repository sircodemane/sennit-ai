import { Button } from '../ui/Button.tsx'
import { Logo } from '../ui/Logo.tsx'
import { useSennit } from '../store.ts'
import { PluginList } from './PluginList.tsx'
import { AddProject } from './AddProject.tsx'
import { ProjectGroup } from './ProjectGroup.tsx'
import { QuitButton } from './QuitButton.tsx'
import styles from './StreamList.module.css'

/** The left region: the logo, projects in the order added with their sessions, then Add project, Settings and Quit. */
export function StreamList() {
  const projects = useSennit((s) => s.projects)
  const sessions = useSennit((s) => s.sessions)
  const features = useSennit((s) => s.features)
  return (
    <aside className={styles.rail} aria-label="Streams">
      <div className={styles.brand}>
        <Logo />
        <h2 className={styles.brandName}>Sennit</h2>
      </div>
      {projects.length === 0 && <p className={styles.empty}>No projects yet.</p>}
      {projects.map((p) => (
        <ProjectGroup
          key={p.id}
          project={p}
          sessions={Object.values(sessions).filter((s) => s.projectId === p.id && !s.workflow)}
          features={Object.values(features).filter((f) => f.projectId === p.id)}
        />
      ))}
      <PluginList />
      <div className={styles.bottom}>
        <AddProject />
        <div className={styles.bottomRow}>
          <Button variant="plain" onClick={() => useSennit.setState({ view: 'settings' })}>
            Settings
          </Button>
          <QuitButton />
        </div>
      </div>
    </aside>
  )
}
