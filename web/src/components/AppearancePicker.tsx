import { useRef, useState, type KeyboardEvent } from 'react'
import type { AccentChoice, Appearance, ThemeChoice } from '../../../shared/types.ts'
import { post } from '../api.ts'
import { useSennit } from '../store.ts'
import { applyAppearance } from '../theme.ts'
import styles from './SettingsPage.module.css'

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]
const ACCENTS: { value: AccentChoice; label: string; swatch: string }[] = [
  { value: 'lagoon', label: 'Lagoon', swatch: styles.swatchLagoon },
  { value: 'iris', label: 'Iris', swatch: styles.swatchIris },
  { value: 'marigold', label: 'Marigold', swatch: styles.swatchMarigold },
  { value: 'moss', label: 'Moss', swatch: styles.swatchMoss },
  { value: 'brick', label: 'Brick', swatch: styles.swatchBrick },
  { value: 'blossom', label: 'Blossom', swatch: styles.swatchBlossom },
]

/** Choose an appearance: applied at once, then saved from the store's settings (never the page's draft). */
// The last appearance the server confirmed, while choices are in flight; null when none are.
let confirmed: Appearance | null = null
let inFlight = 0
let latest = 0

async function choose(next: Partial<Appearance>, onFail: (failed: boolean) => void): Promise<void> {
  const current = useSennit.getState().settings
  if (!current) return
  if (inFlight === 0) confirmed = current.appearance
  const appearance = { ...current.appearance, ...next }
  const mine = ++latest
  inFlight++
  onFail(false)
  applyAppearance(appearance)
  // Update the store now so the page, and Save, see the latest choice before the server echoes it.
  useSennit.setState({ settings: { ...current, appearance } })
  try {
    await post('/api/settings', { ...current, appearance })
    confirmed = appearance
  } catch {
    // Only the newest choice rolls back, to what the server last confirmed; an older failure is overruled by it.
    const now = useSennit.getState().settings
    if (mine === latest && confirmed && now) {
      useSennit.setState({ settings: { ...now, appearance: confirmed } })
      applyAppearance(confirmed)
      onFail(true)
    }
  } finally {
    inFlight--
  }
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string
  options: { value: T; label: string; swatch?: string }[]
  value: T
  onPick: (v: T) => void
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const to = (index + step + options.length) % options.length
    onPick(options[to].value)
    refs.current[to]?.focus()
  }
  return (
    <div className={styles.group}>
      <span className={styles.groupLabel} id={`appearance-${label}`}>
        {label}
      </span>
      <div className={styles.segmented} role="radiogroup" aria-labelledby={`appearance-${label}`}>
        {options.map((o, i) => (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            tabIndex={o.value === value ? 0 : -1}
            className={styles.option}
            onClick={() => onPick(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.swatch && <span className={`${styles.swatch} ${o.swatch}`} aria-hidden="true" />}
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export function AppearancePicker() {
  const appearance = useSennit((s) => s.settings?.appearance)
  const [failed, setFailed] = useState(false)
  if (!appearance) return null
  return (
    <>
      <Segmented label="Theme" options={THEMES} value={appearance.theme} onPick={(theme) => void choose({ theme }, setFailed)} />
      <Segmented label="Accent" options={ACCENTS} value={appearance.accent} onPick={(accent) => void choose({ accent }, setFailed)} />
      {failed && (
        <p role="alert" className={styles.error}>
          Couldn&apos;t save the appearance
        </p>
      )}
    </>
  )
}
