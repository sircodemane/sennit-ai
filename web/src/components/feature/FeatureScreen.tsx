import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { FeatureLeft } from './FeatureLeft.tsx'
import styles from './FeatureScreen.module.css'

/** Placeholder until the task panel is built: holds the aside the Tasks button opens. */
function TaskPanel({ title }: { title: string }) {
  const panelOpen = useSennit((s) => s.panelOpen)
  return (
    <aside className={styles.panel} aria-label="Tasks" data-open={panelOpen}>
      <h2 className={styles.panelTitle}>{title}</h2>
    </aside>
  )
}

/** The middle column for a selected feature: the left pane beside the task panel, which folds into a button when narrow. */
export function FeatureScreen() {
  const feature = useSennit((s) => (s.selectedFeatureId ? s.features[s.selectedFeatureId] : undefined))
  const panelOpen = useSennit((s) => s.panelOpen)
  if (!feature) return null
  return (
    <section className={styles.feature} aria-label="Feature">
      <div className={styles.split}>
        <div className={styles.left}>
          <div className={styles.bar}>
            <Button aria-expanded={panelOpen} onClick={() => useSennit.setState({ panelOpen: !panelOpen })}>
              Tasks
            </Button>
          </div>
          <FeatureLeft feature={feature} />
        </div>
        <TaskPanel title={feature.title} />
      </div>
    </section>
  )
}
