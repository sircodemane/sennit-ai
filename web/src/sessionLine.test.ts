import { describe, expect, it } from 'vitest'
import type { Decision, SessionSummary } from '../../shared/types.ts'
import { decisionShortForm, sessionLine } from './sessionLine.ts'

const now = new Date(2026, 11, 7, 12, 0).getTime()
const base: SessionSummary = {
  id: 's', projectId: 'p', title: 't', cwd: '/x', model: 'opus', permissionMode: 'default',
  createdAt: new Date(now).toISOString(), lastActiveAt: new Date(now).toISOString(),
  state: 'idle', openDecisions: 0, backgroundTasks: 0,
}
const dec = (toolName: string, input: Record<string, unknown>, kind: Decision['kind'] = 'permission'): Decision => ({
  id: 'd', sessionId: 's', createdAt: 't', kind, toolName, input,
})

describe('decisionShortForm', () => {
  it('names the first two words of a shell command', () => {
    expect(decisionShortForm(dec('Bash', { command: 'git push -u origin x' }))).toBe('git push')
    expect(decisionShortForm(dec('PowerShell', { command: 'ls' }))).toBe('ls')
  })
  it('names questions, plans and other tools', () => {
    expect(decisionShortForm(dec('AskUserQuestion', {}, 'question'))).toBe('a question')
    expect(decisionShortForm(dec('ExitPlanMode', {}, 'plan'))).toBe('a plan')
    expect(decisionShortForm(dec('Edit', { file_path: 'a.ts' }))).toBe('Edit')
  })
})

describe('sessionLine', () => {
  const line = (s: Partial<SessionSummary>, decisions: Decision[] = []) => sessionLine({ ...base, ...s }, decisions, now)
  it('needs_you', () => {
    expect(line({ state: 'needs_you', openDecisions: 1 }, [dec('Bash', { command: 'git push -u origin x' })])).toBe('Waiting for you: git push')
    expect(line({ state: 'needs_you', openDecisions: 1 }, [dec('AskUserQuestion', {}, 'question')])).toBe('Waiting for you: a question')
  })
  it('working', () => {
    expect(line({ state: 'working', activity: { kind: 'tool', tool: 'Bash', summary: 'npm test' } })).toBe('Running Bash: npm test')
    expect(line({ state: 'working', activity: { kind: 'tool', tool: 'Bash', summary: '' } })).toBe('Running Bash')
    expect(line({ state: 'working', activity: { kind: 'thinking' } })).toBe('Thinking…')
    expect(line({ state: 'working' })).toBe('Thinking…')
  })
  it('the quiet states', () => {
    expect(line({ state: 'starting' })).toBe('Starting…')
    expect(line({ state: 'done_unread', lastActiveAt: new Date(now - 4 * 60_000).toISOString() })).toBe('Finished 4 min ago')
    expect(line({ state: 'idle', lastActiveAt: new Date(2026, 11, 7, 11, 20).toISOString() })).toBe('Idle since 11:20')
    expect(line({ state: 'idle', lastActiveAt: new Date(2026, 11, 5, 11, 20).toISOString() })).toBe('Idle since Dec 5')
    expect(line({ state: 'asleep' })).toBe('Asleep')
  })
  it('error, cut to 60', () => {
    expect(line({ state: 'error', error: 'x'.repeat(100) })).toBe('x'.repeat(60))
    expect(line({ state: 'error' })).toBe('Error')
  })
  it('interrupted wins over any state', () => {
    expect(line({ state: 'idle', interruptedByShutdown: true })).toBe('Interrupted when Sennit stopped')
  })
})
