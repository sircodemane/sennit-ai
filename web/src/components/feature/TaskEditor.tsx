import { useEffect, useId, useRef, useState } from 'react'
import type { FeatureView, Task, TaskEdit } from '../../../../shared/workflow.ts'
import { useFeatureAct } from '../../featureActions.ts'
import { TASK_STATUS_LABEL } from '../../featureLabels.ts'
import { useSennit } from '../../store.ts'
import { Button } from '../../ui/Button.tsx'
import { Chip } from '../../ui/Chip.tsx'
import styles from './TaskPanel.module.css'

/** A task as the editor holds it: `key` is a stable client key, `locked` marks a started task the server won't let move. */
export type Draft = TaskEdit & { key: string; locked: boolean }

/**
 * The `set_tasks` list for a draft: areas trimmed with empties dropped, a blank testFirst left out. Locked tasks go
 * exactly as stored, since the server refuses any change to a started task's text.
 */
export function toEdits(drafts: Draft[]): TaskEdit[] {
  return drafts.map(({ key: _key, locked, testFirst, areas, ...rest }) => {
    const e: TaskEdit = { ...rest, areas: locked ? areas : (areas ?? []).map((a) => a.trim()).filter((a) => a !== '') }
    if (testFirst !== undefined && (locked || testFirst.trim() !== '')) e.testFirst = testFirst
    return e
  })
}

const editable = (t: Task) => t.status === 'waiting' || t.status === 'needs_you'

function draftsOf(feature: FeatureView): Draft[] {
  return [...feature.tasks].sort((a, b) => a.order - b.order).map((t) => {
    const locked = !editable(t)
    return {
      key: t.id, locked, id: t.id, title: t.title, now: t.now, want: t.want, doneWhen: t.doneWhen,
      // A locked task keeps a missing testFirst missing; an editable one gets a field to type in.
      testFirst: locked ? t.testFirst : t.testFirst ?? '', areas: [...t.areas], dependsOn: [...t.dependsOn],
    }
  })
}

let nextKey = 1
const blank = (): Draft => ({ key: `new-${nextKey++}`, locked: false, title: '', now: '', want: '', doneWhen: '', testFirst: '', areas: [], dependsOn: [] })

type Field = 'title' | 'now' | 'want' | 'doneWhen' | 'testFirst'
export const FIELDS: { field: Field; label: string; rows?: number }[] = [
  { field: 'title', label: 'Title' },
  { field: 'now', label: 'Now', rows: 2 },
  { field: 'want', label: 'Want', rows: 2 },
  { field: 'doneWhen', label: 'Done when', rows: 2 },
  { field: 'testFirst', label: 'Test first', rows: 2 },
]

type DependChoice = { id: string; label: string }

/**
 * What draft `i` can tick under Depends on. New dependencies only on earlier saved tasks (by their current number); a
 * dependency it already holds on a later task, or on one no longer in the list, stays listed so it can be unticked.
 */
function dependChoices(drafts: Draft[], i: number): DependChoice[] {
  const earlier = drafts.slice(0, i).flatMap((e, j) => (e.id ? [{ id: e.id, label: `${j + 1}` }] : []))
  const listed = new Set(earlier.map((c) => c.id))
  const held = (drafts[i].dependsOn ?? []).filter((d) => !listed.has(d)).map((d) => {
    const j = drafts.findIndex((x) => x.id === d)
    return { id: d, label: j >= 0 ? `${j + 1} (comes after this task)` : 'a removed task' }
  })
  return [...earlier, ...held]
}

type CardProps = {
  draft: Draft
  index: number
  /** The Depends on checkboxes: earlier saved tasks, then any other dependency the task already holds (see `dependChoices`). */
  choices: DependChoice[]
  canMoveUp: boolean
  canMoveDown: boolean
  focus: boolean
  /** A save or start is in flight: nothing changes until it answers. */
  disabled: boolean
  status?: Task['status']
  onChange: (d: Draft) => void
  onMove: (by: -1 | 1) => void
  onDelete: () => void
}

function DraftCard({ draft, index, choices, canMoveUp, canMoveDown, focus, disabled, status, onChange, onMove, onDelete }: CardProps) {
  const id = useId()
  const titleRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!focus) return
    titleRef.current?.focus()
    titleRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focus])

  if (draft.locked) {
    return (
      <li className={styles.task} data-locked>
        <div className={styles.taskHead}>
          <span className={styles.taskTitle}>{`${index} · ${draft.title}`}</span>
          {status && <Chip>{TASK_STATUS_LABEL[status]}</Chip>}
        </div>
      </li>
    )
  }

  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch })
  const toggle = (dep: string, on: boolean) =>
    set({ dependsOn: on ? [...(draft.dependsOn ?? []), dep] : (draft.dependsOn ?? []).filter((d) => d !== dep) })

  return (
    <li className={styles.task}>
      <div className={styles.taskHead}>
        <span className={styles.taskTitle}>{`${index}`}</span>
        <Button disabled={disabled || !canMoveUp} onClick={() => onMove(-1)}>Move up</Button>
        <Button disabled={disabled || !canMoveDown} onClick={() => onMove(1)}>Move down</Button>
        <Button disabled={disabled} onClick={onDelete}>Delete</Button>
      </div>
      {FIELDS.map(({ field, label, rows }) => (
        <div key={field} className={styles.note}>
          <label className={styles.noteLabel} htmlFor={`${id}-${field}`}>{label}</label>
          {rows === undefined ? (
            <input
              id={`${id}-${field}`}
              ref={titleRef}
              className={styles.noteBox}
              disabled={disabled}
              value={draft[field] ?? ''}
              onChange={(e) => set({ [field]: e.target.value })}
            />
          ) : (
            <textarea
              id={`${id}-${field}`}
              className={styles.noteBox}
              disabled={disabled}
              rows={rows}
              value={draft[field] ?? ''}
              onChange={(e) => set({ [field]: e.target.value })}
            />
          )}
        </div>
      ))}
      <div className={styles.note}>
        <label className={styles.noteLabel} htmlFor={`${id}-areas`}>Areas</label>
        <textarea
          id={`${id}-areas`}
          className={styles.noteBox}
          disabled={disabled}
          rows={2}
          placeholder="One per line"
          value={(draft.areas ?? []).join('\n')}
          onChange={(e) => set({ areas: e.target.value.split('\n') })}
        />
      </div>
      {choices.length > 0 && (
        <fieldset className={styles.depends}>
          <legend className={styles.noteLabel}>Depends on</legend>
          {choices.map(({ id: dep, label }) => (
            <label key={dep} className={styles.depend}>
              <input type="checkbox" disabled={disabled} checked={draft.dependsOn?.includes(dep) ?? false} onChange={(e) => toggle(dep, e.target.checked)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}
    </li>
  )
}

/**
 * The task list as a draft you edit and save as a whole. The draft is made once when the editor opens and later updates
 * to the feature don't replace it; only your own Save does. Started tasks are shown read-only and stay where they are.
 * `focusTaskId` puts the cursor in that task's title. In plan review it also offers Start.
 */
export function TaskEditor({ feature, onClose, focusTaskId }: { feature: FeatureView; onClose?: () => void; focusTaskId?: string }) {
  const { act, busy, error } = useFeatureAct(feature.id)
  const [drafts, setDrafts] = useState(() => draftsOf(feature))
  const [dirty, setDirty] = useState(false)
  const [focusKey, setFocusKey] = useState(focusTaskId)
  const statusOf = new Map(feature.tasks.map((t) => [t.id, t.status]))

  const change = (next: Draft[]) => {
    setDrafts(next)
    setDirty(true)
  }
  const move = (i: number, by: -1 | 1) => {
    const next = [...drafts]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    change(next)
  }
  const remove = (i: number) => {
    const gone = drafts[i].id
    change(drafts.filter((_, j) => j !== i).map((d) => (gone && d.dependsOn?.includes(gone) ? { ...d, dependsOn: d.dependsOn.filter((x) => x !== gone) } : d)))
  }
  const add = () => {
    const d = blank()
    change([...drafts, d])
    setFocusKey(d.key)
  }

  /** Posts the draft; on success the draft becomes the saved list, so new tasks get their ids. */
  const save = async (): Promise<boolean> => {
    if (!(await act({ type: 'set_tasks', tasks: toEdits(drafts) }))) return false
    const saved = useSennit.getState().features[feature.id]
    if (saved) setDrafts(draftsOf(saved))
    setDirty(false)
    return true
  }
  const start = async () => {
    if (dirty && !(await save())) return
    await act({ type: 'start' })
  }

  return (
    <div className={styles.section}>
      <ol className={styles.tasks} aria-label="Edit tasks">
        {drafts.map((d, i) => (
          <DraftCard
            key={d.key}
            draft={d}
            index={i + 1}
            choices={dependChoices(drafts, i)}
            canMoveUp={i > 0 && !drafts[i - 1].locked}
            canMoveDown={i < drafts.length - 1}
            focus={d.key === focusKey}
            disabled={busy}
            status={d.id ? statusOf.get(d.id) : undefined}
            onChange={(nd) => change(drafts.map((x, j) => (j === i ? nd : x)))}
            onMove={(by) => move(i, by)}
            onDelete={() => remove(i)}
          />
        ))}
      </ol>
      <div className={styles.actions}>
        <Button disabled={busy} onClick={add}>Add task</Button>
        <Button disabled={busy || !dirty} onClick={() => void save()}>Save</Button>
        {onClose && <Button disabled={busy} onClick={onClose}>Close</Button>}
      </div>
      {feature.phase === 'plan_review' && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={busy} onClick={() => void start()}>Start</Button>
        </div>
      )}
      {error && <p className={`${styles.error} ${styles.lines}`} role="alert">{error}</p>}
    </div>
  )
}
