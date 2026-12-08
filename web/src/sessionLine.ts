import { shellToolKind } from '../../shared/tools.ts'
import type { Decision, SessionSummary } from '../../shared/types.ts'
import { clockTime, relativeTime } from './format.ts'

/** A few words saying what a decision is about: `git push`, "a question", "a plan", else the tool name. */
export function decisionShortForm(d: Decision): string {
  if (d.kind === 'question') return 'a question'
  if (d.kind === 'plan') return 'a plan'
  if (shellToolKind(d.toolName) && typeof d.input.command === 'string') {
    const words = d.input.command.trim().split(/\s+/).filter(Boolean)
    if (words.length > 0) return words.slice(0, 2).join(' ')
  }
  return d.toolName
}

/** The second line of a session row: what the session is doing. */
export function sessionLine(s: SessionSummary, decisions: Decision[], now: number): string {
  if (s.interruptedByShutdown) return 'Interrupted when Sennit stopped'
  switch (s.state) {
    case 'needs_you': {
      const first = decisions[0]
      return first ? `Waiting for you: ${decisionShortForm(first)}` : 'Waiting for you'
    }
    case 'working':
      if (s.activity?.kind !== 'tool') return 'Thinking…'
      return s.activity.summary ? `Running ${s.activity.tool}: ${s.activity.summary}` : `Running ${s.activity.tool}`
    case 'starting':
      return 'Starting…'
    case 'done_unread':
      return `Finished ${relativeTime(s.lastActiveAt, now)}`
    case 'idle':
      return `Idle since ${clockTime(s.lastActiveAt, now)}`
    case 'asleep':
      return 'Asleep'
    case 'error':
      return s.error ? s.error.slice(0, 60) : 'Error'
  }
}
