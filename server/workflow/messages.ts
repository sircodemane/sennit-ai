import path from 'node:path'
import type { Feature, ReviewRecord, SessionKind, StreamMessage, Task, TaskLink, WorkflowRole } from '../../shared/workflow.ts'
import { messageLine } from './stream.ts'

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
  /** Implementer and fixer: the live features this one may ask for a task, by id. */
  askable?: { id: string; title: string; project: string }[]
  /** What other features announced, approved, changed or asked for that this session should know. */
  fromOthers?: StreamMessage[]
  /** Planner: the other features in the same repo, what they plan and what they changed so far. */
  repoWork?: { title: string; phase: string; areas: string[]; changedFiles: string[] }[]
  /** Assessor: this feature's tasks, the messages to sort (with the diff for approved/overlap) and the running task. */
  assess?: { tasks: Task[]; messages: (StreamMessage & { diff?: { command: string; text: string } })[]; running?: Task }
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

const REQUESTED_RULE = "Requested tasks join this feature only if the person accepts them; Sennit adds them. Don't plan them yourself; plan around them."

function fromOthers(messages: StreamMessage[] | undefined, heading = 'From other features', forPlanner = false): string[] {
  if (!messages || messages.length === 0) return []
  const lines = messages.map((m) => `- ${messageLine(m)}`).join('\n')
  const rule = forPlanner && messages.some((m) => m.body.kind === 'task_request') ? `\n\n${REQUESTED_RULE}` : ''
  return [section(heading, lines + rule)]
}

function askableSection(askable: MessageInput['askable']): string[] {
  if (!askable || askable.length === 0) return []
  const lines = askable.map((a) => `- ${a.title} (${a.project}): ${a.id}`).join('\n')
  return [section('Features you can ask', `${lines}\n\nUse these ids as featureId in mcp__sennit__request_task.`)]
}

function repoWorkSection(work: MessageInput['repoWork']): string[] {
  if (!work || work.length === 0) return []
  const lines = work.map((w) => `- ${w.title} (${w.phase}). Plans: ${w.areas.join('; ') || 'nothing listed'}. Changed so far: ${w.changedFiles.join(', ') || 'nothing'}.`)
  return [section('Other work in this repo', lines.join('\n'))]
}

/** For an implementer carrying on a task that was started before: what was done, and requests that were turned down meanwhile. */
function pickingUp(task: Task): string[] {
  const lines: string[] = []
  const summary = task.summary?.trim()
  if (summary) lines.push(`You or an earlier session already worked on this task. Its summary:\n\n${summary}`)
  for (const r of task.requested ?? []) {
    if (r.state === 'declined') lines.push(`${r.targetTitle} declined "${r.title}": ${r.note}. Carry on without it, or say why you can't.`)
  }
  return lines.length > 0 ? [section('Picking up', lines.join('\n\n'))] : []
}

function assessParts(feature: Feature, spec: string | undefined, assess: NonNullable<MessageInput['assess']>): string[] {
  const taskLines = assess.tasks.map(
    (t) => `- task ${t.order} [${t.status}] ${t.title} (id ${t.id}). Want: ${t.want}. Areas: ${t.areas.join(', ') || 'none'}. Summary: ${t.summary?.trim() || '—'}`,
  )
  const parts = [
    `# Assess messages for: ${feature.title}`,
    section('This feature', `${feature.phase}. Tasks, in order:\n${taskLines.join('\n')}`),
    section('Spec', spec?.trim() ? spec : '(no spec saved)'),
  ]
  const blocks = assess.messages.map((m, i) => {
    const b = m.body
    const detail: string[] = [messageLine(m)]
    if (b.kind === 'task_request') {
      const t = b.task
      detail.push(`Proposed task: ${t.title}`, `Now: ${t.now}`, `Want: ${t.want}`, `Done when: ${t.doneWhen}`)
      if (t.testFirst?.trim()) detail.push(`Test first: ${t.testFirst}`)
      detail.push(`Areas: ${t.areas.join(', ') || 'none'}`, `Why: ${b.why}`)
    }
    if ((b.kind === 'approved' || b.kind === 'overlap') && m.diff) detail.push(diffBody(m.diff))
    return `### ${i + 1}. ${b.kind} from ${m.from.title} (message ${m.id})\n${detail.join('\n')}`
  })
  parts.push(`## Messages\n\n${blocks.join('\n\n')}`)
  if (assess.running) {
    parts.push(section('Running now', `Task ${assess.running.order} "${assess.running.title}" is running in a session. If it must hear about a message before it finishes, put what to tell it in tellRunning.`))
  }
  parts.push('Call mcp__sennit__report_assessment when done.')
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
      parts.push(...fromOthers(input.fromOthers, 'From other features', true), ...repoWorkSection(input.repoWork))
      break
    case 'implementer': {
      const task = need(input.task, 'a task', kind)
      parts.push(`# Task ${task.order}: ${task.title}`, ...taskSections(task))
      const earlier = input.earlier ?? []
      if (earlier.length > 0) parts.push(section('Earlier tasks', earlier.map((t) => `- ${t.title}: ${t.summary?.trim() || '(no summary)'}`).join('\n')))
      parts.push(...linkedWork(input.links), ...fromOthers(input.fromOthers), ...askableSection(input.askable), ...pickingUp(task))
      parts.push(section('Spec', need(input.spec, 'the spec', kind)))
      parts.push(...requestedChanges(task, input.diff))
      parts.push(`${workLine(feature)} When done, call mcp__sennit__finish_task with a short summary.`)
      break
    }
    case 'fixer': {
      const task = need(input.task, 'a task', kind)
      const review = need(input.review, 'the review', kind)
      parts.push(`# Task ${task.order}: ${task.title}`, ...taskSections(task), ...linkedWork(input.links), ...fromOthers(input.fromOthers), ...askableSection(input.askable), ...requestedChanges(task, input.diff))
      parts.push(section('Review issues to fix', review.issues.map((i) => `- [${i.severity}] ${i.file || '(whole task)'}: ${i.problem}`).join('\n')))
      parts.push(`${workLine(feature)}\nFix the important issues; fix minor ones if they are quick. Then commit and call mcp__sennit__finish_task.`)
      break
    }
    case 'reviewer': {
      const task = need(input.task, 'a task', kind)
      const diff = need(input.diff, 'the diff', kind)
      parts.push(`# Review task ${task.order}: ${task.title}`, section('Want', task.want), section('Done when', task.doneWhen))
      parts.push(section('The change', diffBody(diff)), ...fromOthers(input.fromOthers, 'What the implementer was told by other features'))
      parts.push('Call mcp__sennit__report_review when done.')
      break
    }
    case 'assessor':
      parts.push(...assessParts(feature, input.spec, need(input.assess, 'the messages to assess', kind)))
      break
  }
  return `${parts.join('\n\n')}\n`
}
