import type { SennitTool } from '../claude/connection.ts'
import type { ReviewIssue, WorkflowRole } from '../../shared/workflow.ts'

export const MAX_SPEC_CHARS = 200_000
export const MAX_SUMMARY_CHARS = 4_000
export const MAX_LINK_PATHS = 20
export const MAX_LINK_PATH_CHARS = 500
const MAX_ID_CHARS = 200

export const ROLE_TOOLS: Record<WorkflowRole, readonly string[]> = {
  requirements: ['save_spec', 'list_features', 'read_feature'],
  planning: ['save_tasks', 'list_features', 'read_feature'],
  implementer: ['finish_task', 'register_link'],
  reviewer: ['report_review'],
  assessor: [],
}

const str = (description: string) => ({ type: 'string', description })
const strList = (description: string) => ({ type: 'array', items: { type: 'string' }, description })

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

export type ToolCall =
  | { tool: 'save_spec'; markdown: string }
  | { tool: 'save_tasks'; tasks: unknown }
  | { tool: 'finish_task'; summary: string }
  | { tool: 'list_features' }
  | { tool: 'read_feature'; featureId: string }
  | { tool: 'register_link'; paths: string[] }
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
