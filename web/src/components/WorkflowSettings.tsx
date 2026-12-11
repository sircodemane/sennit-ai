import { useState } from 'react'
import type { ProjectInfo } from '../../../shared/types.ts'
import type { AbsorbChangesGate, TaskRequestsGate, DependencyStartGate, PlanReviewGate, ProjectWorkflowSettings, PushBackGate, TaskReviewGate, WorkflowGates, WorkflowSettings } from '../../../shared/workflow.ts'
import { ABSORB_CHANGES_LABEL, TASK_REQUESTS_LABEL, DEPENDENCY_START_LABEL, PLAN_REVIEW_LABEL, PUSH_BACK_LABEL, TASK_REVIEW_LABEL } from '../featureLabels.ts'
import { displayPath } from '../format.ts'
import { useSennit } from '../store.ts'
import styles from './SettingsPage.module.css'

const USE_MINE = ''

/** The gates for features, yours and per project, and each project's setup command. Controlled: the page owns the value. */
export function WorkflowSettingsEditor({ value, projects, onChange }: {
  value: WorkflowSettings
  projects: ProjectInfo[]
  onChange: (next: WorkflowSettings) => void
}) {
  const homeDir = useSennit((s) => s.homeDir)
  const [projectId, setProjectId] = useState('')
  const project = projects.find((p) => p.id === projectId)

  const setGate = <K extends keyof WorkflowGates>(key: K, v: WorkflowGates[K]) =>
    onChange({ ...value, gates: { ...value.gates, [key]: v } })

  /** Writes one project's entry, dropping the entry when nothing is left in it. */
  const setProject = (id: string, next: ProjectWorkflowSettings) => {
    const gates = next.gates && Object.keys(next.gates).length > 0 ? next.gates : undefined
    const entry: ProjectWorkflowSettings = {}
    if (gates) entry.gates = gates
    if (next.setupCommand) entry.setupCommand = next.setupCommand
    const { [id]: _old, ...rest } = value.projects
    onChange({ ...value, projects: Object.keys(entry).length > 0 ? { ...rest, [id]: entry } : rest })
  }

  const setProjectGate = <K extends keyof WorkflowGates>(id: string, key: K, v: WorkflowGates[K] | undefined) => {
    const { [key]: _old, ...others } = value.projects[id]?.gates ?? {}
    setProject(id, { ...value.projects[id], gates: v === undefined ? others : { ...others, [key]: v } })
  }

  const mine = value.gates
  const entry = project ? value.projects[project.id] : undefined

  return (
    <>
      <label className={styles.field}>
        Plan review
        <select value={value.gates.planReview} onChange={(e) => setGate('planReview', e.target.value as PlanReviewGate)}>
          {(Object.keys(PLAN_REVIEW_LABEL) as PlanReviewGate[]).map((g) => (
            <option key={g} value={g}>{PLAN_REVIEW_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Task review
        <select value={value.gates.taskReview} onChange={(e) => setGate('taskReview', e.target.value as TaskReviewGate)}>
          {(Object.keys(TASK_REVIEW_LABEL) as TaskReviewGate[]).map((g) => (
            <option key={g} value={g}>{TASK_REVIEW_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Push approved work to your project folder
        <select value={value.gates.pushBack} onChange={(e) => setGate('pushBack', e.target.value as PushBackGate)}>
          {(Object.keys(PUSH_BACK_LABEL) as PushBackGate[]).map((g) => (
            <option key={g} value={g}>{PUSH_BACK_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        When another feature's work is ready
        <select value={value.gates.dependencyStart} onChange={(e) => setGate('dependencyStart', e.target.value as DependencyStartGate)}>
          {(Object.keys(DEPENDENCY_START_LABEL) as DependencyStartGate[]).map((g) => (
            <option key={g} value={g}>{DEPENDENCY_START_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        When another feature's change affects this one
        <select value={value.gates.absorbChanges} onChange={(e) => setGate('absorbChanges', e.target.value as AbsorbChangesGate)}>
          {(Object.keys(ABSORB_CHANGES_LABEL) as AbsorbChangesGate[]).map((g) => (
            <option key={g} value={g}>{ABSORB_CHANGES_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        When another feature asks for a task
        <select value={value.gates.taskRequests} onChange={(e) => setGate('taskRequests', e.target.value as TaskRequestsGate)}>
          {(Object.keys(TASK_REQUESTS_LABEL) as TaskRequestsGate[]).map((g) => (
            <option key={g} value={g}>{TASK_REQUESTS_LABEL[g]}</option>
          ))}
        </select>
      </label>
      <p className={styles.muted}>Changes apply to running features from their next step.</p>
      <h3>Per project</h3>
      <label className={styles.field}>
        Project for features
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Choose a project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name} ({displayPath(p.path, homeDir)})</option>
          ))}
        </select>
      </label>
      {project && (
        <>
          <label className={styles.field}>
            {`Plan review for ${project.name}`}
            <select
              value={entry?.gates?.planReview ?? USE_MINE}
              onChange={(e) => setProjectGate(project.id, 'planReview', e.target.value === USE_MINE ? undefined : (e.target.value as PlanReviewGate))}
            >
              <option value={USE_MINE}>Use my setting ({PLAN_REVIEW_LABEL[mine.planReview]})</option>
              {(Object.keys(PLAN_REVIEW_LABEL) as PlanReviewGate[]).map((g) => (
                <option key={g} value={g}>{PLAN_REVIEW_LABEL[g]}</option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            {`Task review for ${project.name}`}
            <select
              value={entry?.gates?.taskReview ?? USE_MINE}
              onChange={(e) => setProjectGate(project.id, 'taskReview', e.target.value === USE_MINE ? undefined : (e.target.value as TaskReviewGate))}
            >
              <option value={USE_MINE}>Use my setting ({TASK_REVIEW_LABEL[mine.taskReview]})</option>
              {(Object.keys(TASK_REVIEW_LABEL) as TaskReviewGate[]).map((g) => (
                <option key={g} value={g}>{TASK_REVIEW_LABEL[g]}</option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            {`Push approved work to your project folder for ${project.name}`}
            <select
              value={entry?.gates?.pushBack ?? USE_MINE}
              onChange={(e) => setProjectGate(project.id, 'pushBack', e.target.value === USE_MINE ? undefined : (e.target.value as PushBackGate))}
            >
              <option value={USE_MINE}>Use my setting ({PUSH_BACK_LABEL[mine.pushBack]})</option>
              {(Object.keys(PUSH_BACK_LABEL) as PushBackGate[]).map((g) => (
                <option key={g} value={g}>{PUSH_BACK_LABEL[g]}</option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Setup command
            <input
              value={entry?.setupCommand ?? ''}
              placeholder="e.g. npm install"
              onChange={(e) => setProject(project.id, { ...entry, setupCommand: e.target.value === '' ? undefined : e.target.value })}
            />
          </label>
          <p className={styles.muted}>Runs once in each new feature clone.</p>
        </>
      )}
    </>
  )
}
