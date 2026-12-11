import { DEFAULT_WORKFLOW_GATES } from '../../../shared/workflow.ts'
import type { FeatureView, Task } from '../../../shared/workflow.ts'

/** A valid feature in the running phase with no tasks; override what the test cares about. */
export const featureView = (over: Partial<FeatureView> = {}): FeatureView => ({
  id: 'f1', projectId: 'p1', title: 'Export CSV', slug: 'export-csv',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  phase: 'running', specVersion: 1, tasksEdited: false, planningSessionIds: [],
  tasks: [], gates: DEFAULT_WORKFLOW_GATES, landing: [], inbound: [],
  ...over,
})

/** A valid waiting task with nothing run yet. */
export const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', order: 1, title: 'Add the button', now: 'No export.', want: 'An export button.', doneWhen: 'It downloads a CSV.',
  areas: [], dependsOn: [], status: 'waiting',
  pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
  ...over,
})
