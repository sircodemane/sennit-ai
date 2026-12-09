import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { FeatureLeft } from './FeatureLeft.tsx'
import styles from './FeatureScreen.module.css'
import { TaskPanel } from './TaskPanel.tsx'

/** The middle column for a selected feature: the left pane beside the task panel, which folds into a button when narrow. */
export function FeatureScreen() {
  const feature = useSennit((s) => (s.selectedFeatureId ? s.features[s.selectedFeatureId] : undefined))
  const panelOpen = useSennit((s) => s.panelOpen)
  if (!feature) return null
  return (
    <section className={styles.feature} aria-label="Feature">
      {/* Above the split, so the narrow overlay opens below it and Tasks can always close it again. */}
      <div className={styles.bar}>
        <Button aria-expanded={panelOpen} onClick={() => useSennit.setState({ panelOpen: !panelOpen })}>
          Tasks
        </Button>
      </div>
      <div className={styles.split}>
        <div className={styles.left}>
          <FeatureLeft key={feature.id} feature={feature} />
        </div>
        {/* Keyed so a draft, an open editor or a pending question never carries over to another feature. */}
        <TaskPanel key={feature.id} feature={feature} />
      </div>
    </section>
  )
}
