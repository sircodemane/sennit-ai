import { useSennit } from '../store.ts'
import { settingsChangeText } from '../sessionLabels.ts'
import type { SettingsItem } from '../timeline.ts'
import styles from './Item.module.css'

/** The quiet conversation line for a change to the session's model, effort or permission mode. */
export function SettingsLine({ item }: { item: SettingsItem }) {
  const models = useSennit((s) => s.settings?.cache.models ?? null)
  return (
    <div className={styles.notice} data-level="info" role="status">
      {settingsChangeText(item, models)}
    </div>
  )
}
