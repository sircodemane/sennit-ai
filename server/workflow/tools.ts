import type { SennitTool } from '../claude/connection.ts'
import type { ProposedTask, ReviewIssue, TaskPatch, WorkflowRole } from '../../shared/workflow.ts'

export const MAX_SPEC_CHARS = 200_000
export const MAX_SUMMARY_CHARS = 4_000
export const MAX_LINK_PATHS = 20
export const MAX_LINK_PATH_CHARS = 500
const MAX_ID_CHARS = 200
const MAX_TITLE_CHARS = 200
const MAX_TASK_TEXT_CHARS = 4_000
const MAX_CALL_CHARS = 300
/** A task's areas and dependsOn lists: how many entries, and how long each may be. */
const MAX_LIST_ITEMS = 50
const MAX_LIST_ITEM_CHARS = 500

export const ROLE_TOOLS: Record<WorkflowRole, readonly string[]> = {
  requirements: ['save_spec', 'list_features', 'read_feature'],
  planning: ['save_tasks', 'list_features', 'read_feature'],
  implementer: ['finish_task', 'register_link', 'announce', 'request_task'],
  reviewer: ['report_review'],
  assessor: ['report_assessment', 'list_features', 'read_feature', 'request_task'],
}

const str = (description: string) => ({ type: 'string', description })
const strList = (description: string) => ({ type: 'array', items: { type: 'string' }, description })

const proposedTaskSchema = {
  type: 'object',
  description: 'The task you want, written the way a planner would write it.',
  properties: {
    title: str('The task title, one line.'),
    now: str('The current state the task starts from.'),
    want: str('What should be true when the task is done.'),
    doneWhen: str('How to tell it is done: checks the reviewer can verify.'),
    testFirst: str('The failing test to write first, when there is one. Leave out when there is none.'),
    areas: strList('Files or code areas the task adds or changes.'),
  },
  required: ['title', 'now', 'want', 'doneWhen'],
  additionalProperties: false,
}

const TOOLS: Record<string, SennitTool> = {
  save_spec: {
    name: 'save_spec',
    description:
      'Save the finished feature spec. Call this once the requirements are settled with the user and you have written the whole spec; ' +
      'each call replaces the previous saved spec, so always send the complete document, never a patch. Sennit shows it to the user for approval.',
    inputSchema: {
      type: 'object',
      properties: { markdown: str('The complete spec as Markdown.') },
      required: ['markdown'],
      additionalProperties: false,
    },
  },
  save_tasks: {
    name: 'save_tasks',
    description:
      'Save the task list that implements the approved spec. Call this once, when the whole plan is ready; each call replaces the previous list, ' +
      'so always send every task, in the order they should run. Sennit checks the list (unique keys, known dependencies, no cycles) and returns any problems to fix.',
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: 'All tasks, in run order.',
          items: {
            type: 'object',
            properties: {
              key: str("Your own short label for the task, unique in this list. Other tasks name it in dependsOn."),
              title: str('The task title, one line.'),
              now: str('The current state the task starts from.'),
              want: str('What should be true when the task is done.'),
              doneWhen: str('How to tell it is done: checks the reviewer can verify.'),
              testFirst: str('The failing test to write first, when there is one. Leave out when there is none.'),
              areas: strList('Files or code areas the task adds or changes.'),
              dependsOn: strList('Keys of the tasks that must finish before this one.'),
            },
            required: ['key', 'title', 'now', 'want', 'doneWhen'],
            additionalProperties: false,
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  finish_task: {
    name: 'finish_task',
    description:
      'Report that you have finished this task. Call this once, after the work is done, tests pass and your changes are committed; ' +
      'it ends your session. Do not call it while work remains.',
    inputSchema: {
      type: 'object',
      properties: { summary: str('A short summary of what you did, what you tested, and anything the reviewer should know.') },
      required: ['summary'],
      additionalProperties: false,
    },
  },
  list_features: {
    name: 'list_features',
    description: 'List the features Sennit is working on in every project, so you can spot related work and dependencies. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  read_feature: {
    name: 'read_feature',
    description:
      "Read one feature's spec, tasks and the files its approved work has changed. Each task shows the reference to use in dependsOn when your task needs it.",
    inputSchema: {
      type: 'object',
      properties: { featureId: str('The id of the feature, from list_features.') },
      required: ['featureId'],
      additionalProperties: false,
    },
  },
  register_link: {
    name: 'register_link',
    description:
      "Register files that link this clone to another feature's work for building and testing (go.work, .cargo/config.toml and the like). " +
      "They must be files git doesn't track. Sennit keeps them out of git so they are never committed.",
    inputSchema: {
      type: 'object',
      properties: { paths: strList('The link files, relative to the clone or absolute inside it. 1 to 20 paths.') },
      required: ['paths'],
      additionalProperties: false,
    },
  },
  announce: {
    name: 'announce',
    description:
      "Tell the features that depend on this one about a change they may care about that isn't obvious from the files " +
      '(a rename, a changed behaviour, a new requirement on callers). Sennit routes it. One or two sentences.',
    inputSchema: {
      type: 'object',
      properties: { summary: str('The change, in one or two sentences.') },
      required: ['summary'],
      additionalProperties: false,
    },
  },
  request_task: {
    name: 'request_task',
    description:
      'Ask another feature for a task it never planned that your work needs. Name the feature (featureId, from your first message, or list_features where you have it) ' +
      'or, when no feature covers it, the project (projectId). The person decides; your task waits until the requested task is approved.',
    inputSchema: {
      type: 'object',
      properties: {
        featureId: str('The feature that should do the task. Leave out when you name a project.'),
        projectId: str('The project, when no feature covers this work. Leave out when you name a feature.'),
        task: proposedTaskSchema,
        why: str('Why your work needs this task.'),
        forTaskId: str('The id of the task that waits for it. Leave out unless Sennit told you to name one.'),
      },
      required: ['task', 'why'],
      additionalProperties: false,
    },
  },
  report_assessment: {
    name: 'report_assessment',
    description:
      'Report how this feature should handle the messages. absorbed: small calls you made, with any edits to waiting tasks. ' +
      'escalate: the person decides, with your reasoning and suggestion. Size each task request. Call once, last.',
    inputSchema: {
      type: 'object',
      properties: {
        result: { type: 'string', enum: ['absorbed', 'escalate'], description: '"absorbed" when you handled it with small calls; "escalate" when the person must decide.' },
        calls: {
          type: 'array',
          description: 'The small calls you made, one line each.',
          items: {
            type: 'object',
            properties: { text: str('The call, one line.'), taskId: str('The task the call is about, when there is one.') },
            required: ['text'],
            additionalProperties: false,
          },
        },
        taskEdits: {
          type: 'array',
          description: 'Edits to waiting tasks. Each names the task by id and gives only the fields that change.',
          items: {
            type: 'object',
            properties: {
              id: str('The id of the task to edit.'),
              title: str('The new title.'),
              now: str('The new current state.'),
              want: str('The new goal.'),
              doneWhen: str('The new checks.'),
              testFirst: str('The new first test.'),
              areas: strList('The new areas.'),
              dependsOn: strList('The new dependencies.'),
            },
            required: ['id'],
            additionalProperties: false,
          },
        },
        reasoning: str('Why the person must decide. Needed for "escalate".'),
        suggestion: str('What you would do. Needed for "escalate".'),
        tellRunning: str('A note for the running implementer, when it needs to know something now.'),
        requests: {
          type: 'array',
          description: 'A size for each task request among the messages.',
          items: {
            type: 'object',
            properties: {
              messageId: { type: 'integer', description: 'The id of the task request message.' },
              size: { type: 'string', enum: ['small', 'changes_plan'], description: '"small" fits this feature as planned; "changes_plan" changes its plan.' },
              note: str('Why you sized it so.'),
            },
            required: ['messageId', 'size', 'note'],
            additionalProperties: false,
          },
        },
      },
      required: ['result'],
      additionalProperties: false,
    },
  },
  report_review: {
    name: 'report_review',
    description:
      "Report the result of your review of this task's changes. Call this once, when the review is complete; it ends your session. " +
      'Use result "clean" when nothing must be fixed (minor notes are allowed), or "issues" with every problem you found.',
    inputSchema: {
      type: 'object',
      properties: {
        result: { type: 'string', enum: ['clean', 'issues'], description: '"clean" when nothing must be fixed before the task is done; otherwise "issues".' },
        issues: {
          type: 'array',
          description: 'Every problem found. Empty when the result is "clean".',
          items: {
            type: 'object',
            properties: {
              file: str("The file the problem is in, or an empty string for a problem with the task as a whole."),
              problem: str('What is wrong and what should change.'),
              severity: {
                type: 'string',
                enum: ['important', 'minor'],
                description: '"important": must be fixed before this task is done (bugs, missing behaviour, broken tests). "minor": worth knowing, not blocking.',
              },
            },
            required: ['file', 'problem', 'severity'],
            additionalProperties: false,
          },
        },
      },
      required: ['result', 'issues'],
      additionalProperties: false,
    },
  },
}

export function toolDefs(role: WorkflowRole): SennitTool[] {
  return ROLE_TOOLS[role].map((n) => TOOLS[n]!)
}

export function allowedToolsFor(role: WorkflowRole): string[] {
  return ROLE_TOOLS[role].map((n) => `mcp__sennit__${n}`)
}

export type AssessmentReport = {
  result: 'absorbed' | 'escalate'
  calls: { text: string; taskId?: string }[]
  taskEdits: TaskPatch[]
  reasoning: string
  suggestion?: string
  tellRunning?: string
  requests: { messageId: number; size: 'small' | 'changes_plan'; note: string }[]
}

export type ToolCall =
  | { tool: 'save_spec'; markdown: string }
  | { tool: 'save_tasks'; tasks: unknown }
  | { tool: 'finish_task'; summary: string }
  | { tool: 'list_features' }
  | { tool: 'read_feature'; featureId: string }
  | { tool: 'register_link'; paths: string[] }
  | { tool: 'announce'; summary: string }
  | { tool: 'request_task'; featureId?: string; projectId?: string; task: ProposedTask; why: string; forTaskId?: string }
  | { tool: 'report_assessment'; report: AssessmentReport }
  | { tool: 'report_review'; result: 'clean' | 'issues'; issues: ReviewIssue[] }

type Parsed = { ok: true; call: ToolCall } | { ok: false; error: string }
const fail = (error: string): Parsed => ({ ok: false, error })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function text(a: Record<string, unknown>, field: string, max: number): string | { error: string } {
  const v = a[field]
  if (typeof v !== 'string' || !v.trim()) return { error: `${field} must be a non-blank string.` }
  if (v.length > max) return { error: `${field} is too long (${v.length} characters; the limit is ${max}).` }
  return v
}

/** Checks a task someone proposes (request_task, answer_ask); returns it trimmed to the known fields. */
export function proposedTask(raw: unknown): ProposedTask | { error: string } {
  if (!isObj(raw)) return { error: 'task must be an object.' }
  const known = ['title', 'now', 'want', 'doneWhen', 'testFirst', 'areas']
  const extra = Object.keys(raw).find((k) => !known.includes(k))
  if (extra) return { error: `task has no field named ${extra}.` }
  const out: ProposedTask = { title: '', now: '', want: '', doneWhen: '', areas: [] }
  for (const f of ['title', 'now', 'want', 'doneWhen'] as const) {
    const v = text(raw, f, f === 'title' ? MAX_TITLE_CHARS : MAX_TASK_TEXT_CHARS)
    if (typeof v !== 'string') return { error: `task ${v.error}` }
    out[f] = v
  }
  if (raw.testFirst !== undefined) {
    if (typeof raw.testFirst !== 'string' || raw.testFirst.length > MAX_TASK_TEXT_CHARS) return { error: 'task testFirst must be a string.' }
    if (raw.testFirst.trim()) out.testFirst = raw.testFirst
  }
  if (raw.areas !== undefined) {
    if (!stringList(raw.areas)) return { error: 'task areas must be a list of strings.' }
    const over = listLimit(raw.areas)
    if (over) return { error: `task areas ${over}` }
    out.areas = raw.areas
  }
  return out
}

function stringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}
/** Why a list is over the caps, or undefined when it is within them. */
function listLimit(list: string[]): string | undefined {
  if (list.length > MAX_LIST_ITEMS) return `can have at most ${MAX_LIST_ITEMS} entries.`
  if (list.some((s) => s.length > MAX_LIST_ITEM_CHARS)) return `entries can be at most ${MAX_LIST_ITEM_CHARS} characters.`
  return undefined
}

function taskPatch(raw: unknown, n: number): TaskPatch | { error: string } {
  const at = `taskEdits ${n}`
  if (!isObj(raw)) return { error: `${at} must be an object.` }
  const id = text(raw, 'id', MAX_ID_CHARS)
  if (typeof id !== 'string') return { error: `${at}: ${id.error}` }
  const patch: TaskPatch = { id: id.trim() }
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'id' || v === undefined) continue
    switch (k) {
      case 'title': case 'now': case 'want': case 'doneWhen': case 'testFirst':
        if (typeof v !== 'string' || v.length > (k === 'title' ? MAX_TITLE_CHARS : MAX_TASK_TEXT_CHARS)) return { error: `${at}: ${k} must be a string within the length limit.` }
        patch[k] = v
        break
      case 'areas': case 'dependsOn': {
        if (!stringList(v)) return { error: `${at}: ${k} must be a list of strings.` }
        const over = listLimit(v)
        if (over) return { error: `${at}: ${k} ${over}` }
        patch[k] = v
        break
      }
      default:
        return { error: `${at}: ${k} is not a task field.` }
    }
  }
  return patch
}

function assessment(args: Record<string, unknown>): Parsed {
  const { result } = args
  if (result !== 'absorbed' && result !== 'escalate') return fail('result must be "absorbed" or "escalate".')
  const list = (field: string): unknown[] | undefined => (args[field] === undefined ? [] : Array.isArray(args[field]) ? (args[field] as unknown[]) : undefined)
  const rawCalls = list('calls'), rawEdits = list('taskEdits'), rawRequests = list('requests')
  if (!rawCalls) return fail('calls must be a list.')
  if (!rawEdits) return fail('taskEdits must be a list.')
  if (!rawRequests) return fail('requests must be a list.')
  const calls: AssessmentReport['calls'] = []
  for (const [i, c] of rawCalls.entries()) {
    if (!isObj(c)) return fail(`Call ${i + 1} must be an object.`)
    const t = text(c, 'text', MAX_CALL_CHARS)
    if (typeof t !== 'string') return fail(`Call ${i + 1}: ${t.error}`)
    if (/[\r\n]/.test(t)) return fail(`Call ${i + 1}: text must be one line.`)
    if (c.taskId !== undefined && typeof c.taskId !== 'string') return fail(`Call ${i + 1}: taskId must be a string.`)
    calls.push(c.taskId ? { text: t, taskId: c.taskId } : { text: t })
  }
  const taskEdits: TaskPatch[] = []
  for (const [i, e] of rawEdits.entries()) {
    const p = taskPatch(e, i + 1)
    if ('error' in p) return fail(p.error)
    taskEdits.push(p)
  }
  const requests: AssessmentReport['requests'] = []
  for (const [i, r] of rawRequests.entries()) {
    if (!isObj(r)) return fail(`Request ${i + 1} must be an object.`)
    if (!Number.isInteger(r.messageId)) return fail(`Request ${i + 1}: messageId must be an integer.`)
    if (r.size !== 'small' && r.size !== 'changes_plan') return fail(`Request ${i + 1}: size must be "small" or "changes_plan".`)
    if (typeof r.note !== 'string' || !r.note.trim()) return fail(`Request ${i + 1}: note must be a non-blank string.`)
    if (requests.some((q) => q.messageId === r.messageId)) return fail(`Size message ${r.messageId} once.`)
    requests.push({ messageId: r.messageId as number, size: r.size, note: r.note })
  }
  for (const f of ['reasoning', 'suggestion', 'tellRunning'] as const)
    if (args[f] !== undefined && typeof args[f] !== 'string') return fail(`${f} must be a string.`)
  const reasoning = (args.reasoning as string | undefined) ?? ''
  const suggestion = args.suggestion as string | undefined
  const tellRunning = args.tellRunning as string | undefined
  if (result === 'absorbed' && taskEdits.length > 0 && calls.length === 0) return fail('Say in calls what each edit changes and why it is small.')
  if (result === 'escalate') {
    if (!reasoning.trim()) return fail('An escalation needs reasoning.')
    if (!suggestion?.trim()) return fail('An escalation needs a suggestion.')
  }
  const report: AssessmentReport = { result, calls, taskEdits, reasoning, requests }
  if (suggestion?.trim()) report.suggestion = suggestion
  if (tellRunning?.trim()) report.tellRunning = tellRunning
  return { ok: true, call: { tool: 'report_assessment', report } }
}

export function parseToolCall(role: WorkflowRole, name: string, args: unknown): Parsed {
  if (!ROLE_TOOLS[role].includes(name)) return fail(`Sennit's ${role} session has no tool named ${name}.`)
  if (!isObj(args)) return fail(`${name} needs an object of arguments.`)
  switch (name) {
    case 'save_spec': {
      const markdown = text(args, 'markdown', MAX_SPEC_CHARS)
      return typeof markdown === 'string' ? { ok: true, call: { tool: 'save_spec', markdown } } : fail(markdown.error)
    }
    case 'finish_task': {
      const summary = text(args, 'summary', MAX_SUMMARY_CHARS)
      return typeof summary === 'string' ? { ok: true, call: { tool: 'finish_task', summary } } : fail(summary.error)
    }
    case 'list_features':
      return { ok: true, call: { tool: 'list_features' } }
    case 'read_feature': {
      const featureId = text(args, 'featureId', MAX_ID_CHARS)
      return typeof featureId === 'string' ? { ok: true, call: { tool: 'read_feature', featureId: featureId.trim() } } : fail(featureId.error)
    }
    case 'register_link': {
      const { paths } = args
      if (!Array.isArray(paths) || paths.length === 0) return fail('paths must be a list of 1 to 20 file paths.')
      if (paths.length > MAX_LINK_PATHS) return fail(`paths has ${paths.length} entries; the limit is ${MAX_LINK_PATHS}.`)
      for (const p of paths) {
        if (typeof p !== 'string' || !p.trim()) return fail('Every path must be a non-blank string.')
        if (p.length >= MAX_LINK_PATH_CHARS) return fail(`A path is too long (${p.length} characters; the limit is ${MAX_LINK_PATH_CHARS - 1}).`)
      }
      return { ok: true, call: { tool: 'register_link', paths: paths as string[] } }
    }
    case 'announce': {
      const summary = text(args, 'summary', MAX_SUMMARY_CHARS)
      return typeof summary === 'string' ? { ok: true, call: { tool: 'announce', summary } } : fail(summary.error)
    }
    case 'request_task': {
      const { featureId, projectId } = args
      for (const [k, v] of [['featureId', featureId], ['projectId', projectId], ['forTaskId', args.forTaskId]] as const)
        if (v !== undefined && (typeof v !== 'string' || v.length > MAX_ID_CHARS)) return fail(`${k} must be a string.`)
      const hasFeature = typeof featureId === 'string' && featureId.trim() !== ''
      const hasProject = typeof projectId === 'string' && projectId.trim() !== ''
      if (hasFeature === hasProject) return fail('Name the feature with featureId, or a project with no feature for this work with projectId; not both.')
      const task = proposedTask(args.task)
      if ('error' in task) return fail(task.error)
      const why = text(args, 'why', MAX_SUMMARY_CHARS)
      if (typeof why !== 'string') return fail(why.error)
      const call: ToolCall = { tool: 'request_task', task, why }
      if (hasFeature) call.featureId = (featureId as string).trim()
      else call.projectId = (projectId as string).trim()
      if (typeof args.forTaskId === 'string' && args.forTaskId.trim()) call.forTaskId = args.forTaskId.trim()
      return { ok: true, call }
    }
    case 'report_assessment':
      return assessment(args)
    case 'save_tasks':
      if (!Array.isArray(args.tasks)) return fail('tasks must be a list of tasks.')
      return { ok: true, call: { tool: 'save_tasks', tasks: args.tasks } }
    case 'report_review': {
      const { result } = args
      if (result !== 'clean' && result !== 'issues') return fail('result must be "clean" or "issues".')
      if (!Array.isArray(args.issues)) return fail('issues must be a list (empty when the result is "clean").')
      const issues: ReviewIssue[] = []
      for (const [i, raw] of args.issues.entries()) {
        if (!isObj(raw)) return fail(`Issue ${i + 1} must be an object.`)
        const { file, problem, severity } = raw
        if (typeof file !== 'string') return fail(`Issue ${i + 1}: file must be a string ("" for a task-wide issue).`)
        if (typeof problem !== 'string' || !problem.trim()) return fail(`Issue ${i + 1}: problem must be a non-blank string.`)
        if (severity !== 'important' && severity !== 'minor') return fail(`Issue ${i + 1}: severity must be "important" or "minor".`)
        issues.push({ file, problem, severity })
      }
      if (result === 'issues' && issues.length === 0) return fail('A review with result "issues" needs at least one issue.')
      if (result === 'clean' && issues.some((x) => x.severity === 'important'))
        return fail(`A clean review can't have important issues; report result "issues".`)
      return { ok: true, call: { tool: 'report_review', result, issues } }
    }
    default:
      return fail(`Sennit's ${role} session has no tool named ${name}.`)
  }
}
