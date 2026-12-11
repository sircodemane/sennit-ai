import type { FeatureAction } from '../../shared/workflow.ts'

const TYPES = [
  'plan_it', 'replan', 'back_to_requirements', 'start', 'pause', 'resume', 'retry', 'dismiss_assessor', 'continue_anyway', 'nudge',
  'approve', 'request_changes', 'skip', 'push', 'set_tasks', 'start_task', 'remove_dependency', 'answer_ask',
] as const

const text = (o: Record<string, unknown>, key: string): string => {
  const v = o[key]
  if (typeof v !== 'string') throw new Error(`${key} must be text.`)
  return v
}

/** Checks the shape of a feature action's body. The runner validates what the tasks in `set_tasks` contain. Throws a 400-ready message. */
export function parseFeatureAction(body: unknown): FeatureAction {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('The request body must be a JSON object.')
  const o = body as Record<string, unknown>
  const type = o.type
  if (typeof type !== 'string' || !(TYPES as readonly string[]).includes(type)) throw new Error(`type must be one of: ${TYPES.join(', ')}.`)
  switch (type as (typeof TYPES)[number]) {
    case 'replan': {
      const c = o.confirmReplace
      if (c !== undefined && typeof c !== 'boolean') throw new Error('confirmReplace must be true or false.')
      return c === undefined ? { type: 'replan' } : { type: 'replan', confirmReplace: c }
    }
    case 'retry':
      return o.taskId === undefined ? { type: 'retry' } : { type: 'retry', taskId: text(o, 'taskId') }
    case 'approve':
      return { type: 'approve', taskId: text(o, 'taskId') }
    case 'skip':
      return { type: 'skip', taskId: text(o, 'taskId') }
    case 'request_changes':
      return { type: 'request_changes', taskId: text(o, 'taskId'), note: text(o, 'note') }
    case 'set_tasks':
      if (!Array.isArray(o.tasks)) throw new Error('tasks must be a list.')
      return { type: 'set_tasks', tasks: o.tasks as never }
    case 'start_task':
      return { type: 'start_task', taskId: text(o, 'taskId') }
    case 'remove_dependency':
      return { type: 'remove_dependency', taskId: text(o, 'taskId'), ref: text(o, 'ref') }
    case 'answer_ask': {
      const answer = o.answer
      if (answer !== 'accept' && answer !== 'decline') throw new Error('answer must be accept or decline.')
      const out: Extract<FeatureAction, { type: 'answer_ask' }> = { type: 'answer_ask', askId: text(o, 'askId'), answer }
      if (o.note !== undefined) out.note = text(o, 'note')
      if (o.task !== undefined) {
        if (typeof o.task !== 'object' || o.task === null || Array.isArray(o.task)) throw new Error('task must be an object.')
        out.task = o.task as never
      }
      return out
    }
    default:
      return { type } as FeatureAction
  }
}
