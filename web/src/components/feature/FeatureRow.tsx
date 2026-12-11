import type { FeatureView } from '../../../../shared/workflow.ts'
import { showFeature } from '../../featureActions.ts'
import { featureLine } from '../../connections.ts'
import { featureDot } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import { StatusDot } from '../StatusDot.tsx'
import styles from '../SessionRow.module.css'

/** A feature in the sidebar: its title and where it is, styled like a session row, with no menu. */
export function FeatureRow({ feature }: { feature: FeatureView }) {
  const selected = useSennit((s) => s.selectedFeatureId === feature.id)
  const sessions = useSennit((s) => s.sessions)
  const features = useSennit((s) => s.features)
  const projects = useSennit((s) => s.projects)
  const state = featureDot(feature, sessions)
  return (
    <li className={selected ? `${styles.row} ${styles.selected}` : styles.row}>
      <StatusDot state={state} />
      <button className={state === 'needs_you' ? `${styles.title} ${styles.hot}` : styles.title} onClick={() => showFeature(feature.id)}>
        {feature.title}
      </button>
      <div className={state === 'waiting' ? `${styles.line} ${styles.waiting}` : styles.line} data-waiting={state === 'waiting' ? '' : undefined}>{featureLine(feature, features, projects)}</div>
    </li>
  )
}
