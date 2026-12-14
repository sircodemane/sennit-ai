import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { PermissionMode, SessionSettingsChange, SessionSummary } from '../../../shared/types.ts'
import { PERMISSION_MODE_INFO, PERMISSION_MODES } from '../../../shared/types.ts'
import { errorMessage, post } from '../api.ts'
import { effortLabel, FALLBACK_MODELS, modelLabel } from '../sessionLabels.ts'
import { useSennit } from '../store.ts'
import styles from './SessionSettings.module.css'

type Setting = 'model' | 'effort' | 'permissionMode'
/** A setting's value as posted: `null` is effort's "Model default". */
type Value = string | null
type Option = { value: Value; content: ReactNode }

const NAMES: Record<Setting, string> = { model: 'Model', effort: 'Effort', permissionMode: 'Permission mode' }
const MODES = PERMISSION_MODES.filter((m) => (m as string) !== 'bypassPermissions')

/** The session's model, effort and permission mode as chips, each opening a menu that changes it for this session. */
export function SessionSettings({ session }: { session: SessionSummary }) {
  const cached = useSennit((s) => s.settings?.cache.models ?? null)
  const [open, setOpen] = useState<Setting | null>(null)
  const [pending, setPending] = useState<Partial<Record<Setting, Value>>>({})
  const [error, setError] = useState<{ setting: Setting; message: string } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const latest = useRef<Partial<Record<Setting, number>>>({})

  useEffect(() => {
    if (open === null) return
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])

  const models = cached && cached.length > 0 ? cached : FALLBACK_MODELS
  const modelOptions = models.some((m) => m.value === session.model) ? models : [...models, { value: session.model, displayName: session.model }]
  const levels = modelOptions.find((m) => m.value === session.model)?.supportedEffortLevels ?? []
  const effortLevels = session.effort && !levels.includes(session.effort) ? [...levels, session.effort] : levels

  const toggle = (setting: Setting) => {
    setError(null)
    setOpen(open === setting ? null : setting)
  }

  const choose = async (setting: Setting, value: Value) => {
    setOpen(null)
    setError(null)
    const token = (latest.current[setting] ?? 0) + 1
    latest.current[setting] = token
    setPending((p) => ({ ...p, [setting]: value }))
    const change: SessionSettingsChange =
      setting === 'model' ? { model: value ?? 'default' } : setting === 'effort' ? { effort: value } : { permissionMode: value as PermissionMode }
    try {
      await post(`/api/sessions/${encodeURIComponent(session.id)}/settings`, change)
    } catch (err) {
      if (latest.current[setting] === token) {
        setError({ setting, message: errorMessage(err) })
        setOpen(setting)
      }
    } finally {
      if (latest.current[setting] === token) setPending(({ [setting]: _, ...rest }) => rest)
    }
  }

  /** The value a chip shows: the one being applied, else the stored one. */
  const shown = (setting: Setting, stored: Value): Value => (setting in pending ? (pending[setting] ?? null) : stored)

  const menu = (setting: Setting, label: string, current: Value, options: Option[], footer?: ReactNode) => (
    <SettingMenu
      key={setting}
      name={NAMES[setting]}
      label={label}
      pending={setting in pending}
      open={open === setting}
      current={current}
      options={options}
      error={error?.setting === setting ? error.message : null}
      footer={footer}
      onToggle={() => toggle(setting)}
      onClose={() => setOpen(null)}
      onChoose={(value) => void choose(setting, value)}
    />
  )

  const effortValue = shown('effort', session.effort ?? null)
  const modeValue = (shown('permissionMode', session.permissionMode) ?? session.permissionMode) as PermissionMode

  return (
    <div ref={root} className={styles.settings}>
      {menu(
        'model',
        modelLabel(shown('model', session.model) ?? session.model, cached),
        session.model,
        modelOptions.map((m) => ({ value: m.value, content: m.displayName })),
      )}
      {effortLevels.length > 0 &&
        menu('effort', effortLabel(effortValue ?? undefined), session.effort ?? null, [
          { value: null, content: 'Model default' },
          ...effortLevels.map((level) => ({ value: level, content: level })),
        ])}
      {menu(
        'permissionMode',
        PERMISSION_MODE_INFO[modeValue]?.label ?? modeValue,
        session.permissionMode,
        MODES.map((mode) => ({
          value: mode,
          content: (
            <span className={styles.mode}>
              <span className={styles.modeName}>
                {PERMISSION_MODE_INFO[mode].label} <span className={styles.raw}>{mode}</span>
              </span>
              <span className={styles.description}>{PERMISSION_MODE_INFO[mode].description}</span>
            </span>
          ),
        })),
        <p className={styles.note}>Sennit's gates still ask in every mode.</p>,
      )}
    </div>
  )
}

type MenuProps = {
  name: string
  label: string
  pending: boolean
  open: boolean
  current: Value
  options: Option[]
  error: string | null
  footer: ReactNode
  onToggle: () => void
  onClose: () => void
  onChoose: (value: Value) => void
}

/** One chip and its menu. Opening it focuses the current value; arrows move, Escape closes. */
function SettingMenu({ name, label, pending, open, current, options, error, footer, onToggle, onClose, onChoose }: MenuProps) {
  const chip = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const items = list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
    const checked = list.current?.querySelector<HTMLElement>('[aria-checked="true"]')
    ;(checked ?? items?.[0])?.focus()
  }, [open])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      chip.current?.focus()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])
    if (items.length === 0) return
    e.preventDefault()
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length
    items[next]!.focus()
  }

  return (
    <div className={styles.setting} onKeyDown={open ? onKeyDown : undefined}>
      <button
        ref={chip}
        type="button"
        className={styles.chip}
        aria-label={`${name}: ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-pending={pending || undefined}
        onClick={onToggle}
      >
        {label}
        <span className={styles.caret} aria-hidden="true">▾</span>
      </button>
      {open && (
        <div ref={list} className={styles.menu} role="menu" aria-label={name}>
          {error !== null && (
            <div role="alert" className={styles.error}>
              {error}
            </div>
          )}
          {options.map((o) => (
            <button
              key={o.value ?? ''}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === current}
              className={styles.item}
              onClick={() => {
                // The menu closes under the focus; give it back to the chip.
                chip.current?.focus()
                onChoose(o.value)
              }}
            >
              {o.content}
            </button>
          ))}
          {footer}
        </div>
      )}
    </div>
  )
}
