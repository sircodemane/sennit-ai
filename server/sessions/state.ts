import type { ClaudeState, SessionState } from '../../shared/types.ts'

/** The status dot. Precedence: error > starting > asleep > needs_you > working > done_unread > idle. */
export function deriveState(s: {
  hasProcess: boolean; starting: boolean; error?: string; claudeState?: ClaudeState; openDecisions: number; unread: boolean
}): SessionState {
  if (s.error) return 'error'
  if (s.starting) return 'starting'
  if (!s.hasProcess) return 'asleep'
  if (s.openDecisions > 0) return 'needs_you'
  if (s.claudeState === 'running' || s.claudeState === 'requires_action') return 'working'
  if (s.unread) return 'done_unread'
  return 'idle'
}
