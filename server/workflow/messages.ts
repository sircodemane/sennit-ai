import path from 'node:path'
import type { Feature, ReviewRecord, SessionKind, Task, TaskLink, WorkflowRole } from '../../shared/workflow.ts'

/** The role briefs. The build copies them next to the compiled module (scripts/copy-prompts.ts). */
export const PROMPTS_DIR: string = path.join(import.meta.dirname, 'prompts')

/** The brief passed to a session of this role with `--append-system-prompt-file`. */
export function briefPath(role: WorkflowRole): string {
  return path.join(PROMPTS_DIR, `${role}.md`)
}

/** A diff longer than this is left out of a first message; the session runs the command instead. */
export const DIFF_INLINE_CHARS = 60_000

export type MessageInput = {
  feature: Feature; startText?: string; spec?: string; task?: Task
  /** Approved or skipped tasks before this one, in order, with their summaries. */
  earlier?: Task[]
  /** Fixer: the review to answer. */
  review?: ReviewRecord
  /** Reviewer, and implementer after Request changes. */
  diff?: { command: string; text: string }
  /** Implementer and fixer: the links of the feature's tasks, the latest per upstream branch. */
  links?: TaskLink[]
}

const section = (heading: string, body: string) => `## ${heading}\n\n${body.trim()}`

/** A fence longer than any run of backticks in the text, so the diff can't close it early. */
function fenced(lang: string, text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${lang}\n${text.replace(/\n$/, '')}\n${fence}`
}

function diffBody(diff: { command: string; text: string }): string {
  const run = `Run \`${diff.command}\` to see it.`
  return diff.text.length <= DIFF_INLINE_CHARS
    ? `${run}\n\n${fenced('diff', diff.text)}`
    : `${run}\n\nThe diff is too large to include; run the command above.`
}

function need<T>(value: T | undefined, what: string, kind: SessionKind): T {
  if (value === undefined) throw new Error(`firstMessage(${kind}) needs ${what}`)
  return value
}

function taskSections(task: Task): string[] {
  const parts = [section('Now', task.now), section('Want', task.want), section('Done when', task.doneWhen)]
  if (task.testFirst?.trim()) parts.push(section('Test first', task.testFirst))
  if (task.areas.length > 0) parts.push(section('Areas', task.areas.map((a) => `- ${a}`).join('\n')))
  return parts
}

const short = (commit: string): string => commit.slice(0, 7)

function linkLine(l: TaskLink): string {
  const how = l.mode === 'stack'
    ? 'already merged into this branch.'
    : `a read-only copy is at ${l.path}.` +
      (l.submodule ? ` The submodule ${l.submodule} is this repo: check it out at ${short(l.commit)} (fetch it from ${l.path}).` : '')
  return `${l.upstreamTitle} (branch ${l.upstreamBranch}, commit ${short(l.commit)}): ${how}`
}

const LINK_RULE =
  "Link to this work only for building and testing, through files git doesn't track (go.work, .cargo/config.toml, npm link and the like). " +
  'Register those files with mcp__sennit__register_link. If you already have link files from an earlier task, update them to the path above. ' +
  'If the only way to link is to edit a tracked file, stop and say so instead: Sennit will ask the person. ' +
  "Never commit a path into Sennit's folders: Sennit checks your commits for one."

function linkedWork(links: TaskLink[] | undefined): string[] {
  return links && links.length > 0 ? [section('Linked work', `${links.map(linkLine).join('\n')}\n\n${LINK_RULE}`)] : []
}

function workLine(feature: Feature): string {
  const branch = feature.clone?.branch
  return branch ? `Work in this folder on branch ${branch}.` : 'Work in this folder on the current branch.'
}

function requestedChanges(task: Task, diff: MessageInput['diff']): string[] {
  const parts: string[] = []
  if (task.pass > 1 && task.note?.trim()) parts.push(section('Requested changes', task.note))
  if (diff) parts.push(section('The change so far', diffBody(diff)))
  return parts
}

/** The first user message of a workflow session. The headings are fixed: tests and later tooling rely on them. */
export function firstMessage(kind: SessionKind, input: MessageInput): string {
  const { feature } = input
  const parts: string[] = []
  switch (kind) {
    case 'requirements':
      parts.push(`# Feature: ${feature.title}`, section('Starting point', input.startText?.trim() ? input.startText : '(none given)'))
      break
    case 'planning':
      parts.push(`# Feature: ${feature.title}`, section('Spec', need(input.spec, 'the spec', kind)))
      break
    case 'implementer': {
      const task = need(input.task, 'a task', kind)
      parts.push(`# Task ${task.order}: ${task.title}`, ...taskSections(task))
      const earlier = input.earlier ?? []
      if (earlier.length > 0) parts.push(section('Earlier tasks', earlier.map((t) => `- ${t.title}: ${t.summary?.trim() || '(no summary)'}`).join('\n')))
      parts.push(...linkedWork(input.links))
      parts.push(section('Spec', need(input.spec, 'the spec', kind)))
      parts.push(...requestedChanges(task, input.diff))
      parts.push(`${workLine(feature)} When done, call mcp__sennit__finish_task with a short summary.`)
      break
    }
    case 'fixer': {
      const task = need(input.task, 'a task', kind)
      const review = need(input.review, 'the review', kind)
      parts.push(`# Task ${task.order}: ${task.title}`, ...taskSections(task), ...linkedWork(input.links), ...requestedChanges(task, input.diff))
      parts.push(section('Review issues to fix', review.issues.map((i) => `- [${i.severity}] ${i.file || '(whole task)'}: ${i.problem}`).join('\n')))
      parts.push(`${workLine(feature)}\nFix the important issues; fix minor ones if they are quick. Then commit and call mcp__sennit__finish_task.`)
      break
    }
    case 'reviewer': {
      const task = need(input.task, 'a task', kind)
      const diff = need(input.diff, 'the diff', kind)
      parts.push(`# Review task ${task.order}: ${task.title}`, section('Want', task.want), section('Done when', task.doneWhen))
      parts.push(section('The change', diffBody(diff)))
      parts.push('Call mcp__sennit__report_review when done.')
      break
    }
    case 'assessor':
      throw new Error('Task 6')
  }
  return `${parts.join('\n\n')}\n`
}
