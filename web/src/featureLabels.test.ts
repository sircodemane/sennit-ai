import { describe, expect, it } from 'vitest'
import {
  TASK_STATUS_LABEL, REASON_LABEL, TASK_REVIEW_LABEL, PLAN_REVIEW_LABEL, STAGES,
  currentTask, featureLine, featureDot, stageIndex, reviewLine, sessionLinkLabel, sessionHeading, originLine, planMarkdown, askTitle,
} from './featureLabels.ts'
import { featureView, task } from './test/features.ts'
import type { ReviewSummary } from '../../shared/workflow.ts'
import type { SessionSummary } from '../../shared/types.ts'

const review = (over: Partial<ReviewSummary>): ReviewSummary => ({ pass: 1, round: 1, result: 'clean', important: 0, minor: 0, file: 'r.json', ...over })
const sess = (state: SessionSummary['state']) => ({ state }) as SessionSummary

describe('label tables', () => {
  it('has the exact words', () => {
    expect(TASK_STATUS_LABEL).toEqual({
      waiting: 'waiting', implementing: 'implementing', agent_review: 'agent review', fixing: 'fixing',
      your_review: 'your review', approved: 'approved', skipped: 'skipped', needs_you: 'needs you',  blocked: 'blocked',
    })
    expect(REASON_LABEL).toEqual({
      review_limit: 'review limit reached', nothing_committed: 'nothing committed', session_failed: 'session failed',
      stopped_without_finishing: 'stopped without finishing', setup_failed: 'setup failed', started_in_worktree: 'started in a worktree',
      dependency_lost: 'dependency lost', stack_conflict: 'merge conflict', link_failed: 'linking failed', local_link_committed: 'local link committed',
      assessor_failed: 'assessment failed', request_declined: 'request declined',
    })
    expect(TASK_REVIEW_LABEL).toEqual({ off: 'No review', agent: 'Agent only', human: 'You only', agent_then_human: 'Agent, then you' })
    expect(PLAN_REVIEW_LABEL).toEqual({ ask: 'Ask me', auto: 'Go straight on' })
    expect(STAGES).toEqual(['Requirements', 'Planning', 'Running', 'Testing', 'Finalize'])
  })
})

describe('currentTask', () => {
  it('is the first unfinished task by order', () => {
    const f = featureView({ tasks: [
      task({ id: 'c', order: 3, status: 'waiting' }), task({ id: 'a', order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'skipped' }),
    ] })
    expect(currentTask(f)?.id).toBe('c')
    expect(currentTask(featureView())).toBeUndefined()
  })
})

describe('featureLine', () => {
  const four = (status2: Parameters<typeof task>[0] = {}) => featureView({ tasks: [
    task({ id: 'a', order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'agent_review', ...status2 }),
    task({ id: 'c', order: 3 }), task({ id: 'd', order: 4 }),
  ] })
  it('names each phase', () => {
    expect(featureLine(featureView({ phase: 'requirements' }))).toBe('requirements')
    expect(featureLine(featureView({ phase: 'planning' }))).toBe('planning')
    expect(featureLine(featureView({ phase: 'plan_review' }))).toBe('plan review')
    expect(featureLine(featureView({ phase: 'preparing' }))).toBe('preparing clone')
    expect(featureLine(featureView({ phase: 'preparing', setup: { status: 'running', command: 'x', output: '' } }))).toBe('running setup')
  })
  it('shows the current task while running', () => {
    expect(featureLine(four())).toBe('task 2/4 · agent review')
  })
  it('prefixes paused', () => {
    expect(featureLine({ ...four(), paused: { resume: { kind: 'none' } } })).toBe('paused · task 2/4 · agent review')
  })
  it('blocked beats paused', () => {
    const f = featureView({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'd', retry: 'setup' }, paused: { resume: { kind: 'none' } } })
    expect(featureLine(f)).toBe('needs you: setup failed')
  })
  it('done counts tasks, or says all done when some were skipped', () => {
    const done = featureView({ phase: 'done', tasks: [task({ order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'approved' })] })
    expect(featureLine(done)).toBe('all 2 tasks approved')
    const skipped = featureView({ phase: 'done', tasks: [task({ order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'skipped' })] })
    expect(featureLine(skipped)).toBe('all tasks done')
  })
})

describe('featureDot', () => {
  const live = (over = {}) => featureView({ live: { kind: 'implementer', sessionId: 's1', toolCalled: false, followUpSent: false }, ...over })
  it('is needs_you when something needs you', () => {
    expect(featureDot(live({ phase: 'plan_review' }), { s1: sess('working') })).toBe('needs_you')
  })
  it('is idle when paused or done', () => {
    expect(featureDot(live({ paused: { resume: { kind: 'none' } } }), { s1: sess('working') })).toBe('idle')
    expect(featureDot(live({ phase: 'done' }), { s1: sess('working') })).toBe('idle')
  })
  it('follows a working or starting live session, else idle', () => {
    expect(featureDot(live(), { s1: sess('working') })).toBe('working')
    expect(featureDot(live(), { s1: sess('starting') })).toBe('starting')
    expect(featureDot(live(), { s1: sess('done_unread') })).toBe('idle')
    expect(featureDot(live(), {})).toBe('idle')
    expect(featureDot(featureView(), { s1: sess('working') })).toBe('idle')
  })
})

describe('stageIndex', () => {
  it('maps phases to stages', () => {
    expect(stageIndex('requirements')).toBe(0)
    expect(stageIndex('planning')).toBe(1)
    expect(stageIndex('plan_review')).toBe(1)
    expect(stageIndex('preparing')).toBe(2)
    expect(stageIndex('running')).toBe(2)
    expect(stageIndex('done')).toBe(2)
  })
})

describe('reviewLine', () => {
  it('is undefined with no reviews in this pass', () => {
    expect(reviewLine(task())).toBeUndefined()
    expect(reviewLine(task({ pass: 2, reviews: [review({ pass: 1 })] }))).toBeUndefined()
  })
  it('reads clean after 0, 1 and 2 fixes', () => {
    expect(reviewLine(task({ reviews: [review({ round: 1 })] }))).toBe('Agent review: clean')
    expect(reviewLine(task({ reviews: [review({ round: 1, result: 'issues', important: 1 }), review({ round: 2 })] }))).toBe('Agent review: clean after 1 fix')
    expect(reviewLine(task({ reviews: [
      review({ round: 1, result: 'issues', important: 2 }), review({ round: 2, result: 'issues', important: 1 }), review({ round: 3 }),
    ] }))).toBe('Agent review: clean after 2 fixes')
  })
  it('appends minor noted to a clean line', () => {
    expect(reviewLine(task({ reviews: [review({ round: 1, result: 'issues', important: 1 }), review({ round: 2, minor: 2 })] })))
      .toBe('Agent review: clean after 1 fix (2 minor noted)')
    expect(reviewLine(task({ reviews: [review({ minor: 1 })] }))).toBe('Agent review: clean (1 minor noted)')
  })
  it('does not count minor-only issue rounds as fixes', () => {
    expect(reviewLine(task({ reviews: [review({ round: 1, result: 'issues', minor: 3 }), review({ round: 2 })] }))).toBe('Agent review: clean')
  })
  it('shows the counts when the last round has issues', () => {
    expect(reviewLine(task({ reviews: [review({ result: 'issues', important: 2, minor: 1 })] }))).toBe('Agent review: 2 important, 1 minor')
  })
  it('ignores earlier passes', () => {
    expect(reviewLine(task({ pass: 2, reviews: [review({ pass: 1, round: 1, result: 'issues', important: 1 }), review({ pass: 2, round: 2 })] })))
      .toBe('Agent review: clean')
  })
})

describe('sessionLinkLabel', () => {
  const s = (over = {}) => ({ sessionId: 's', kind: 'implementer' as const, pass: 1, round: 0, startHead: 'h', at: 'a', ...over })
  it('names the kind and round', () => {
    expect(sessionLinkLabel(s())).toBe('implementer')
    expect(sessionLinkLabel(s({ kind: 'fixer', round: 2 }))).toBe('fixer 2')
    expect(sessionLinkLabel(s({ kind: 'reviewer', round: 1 }))).toBe('review 1')
  })
  it('prefixes later passes', () => {
    expect(sessionLinkLabel(s({ pass: 2, kind: 'fixer', round: 3 }))).toBe('pass 2 · fixer 3')
  })
})

describe('sessionHeading and originLine', () => {
  const f = featureView({ tasks: [task({ id: 'a', order: 1 }), task({ id: 'b', order: 2, title: 'Wire it' })] })
  it('headings', () => {
    expect(sessionHeading(f, { featureId: 'f1', role: 'requirements', kind: 'requirements' }, false)).toBe('Requirements chat')
    expect(sessionHeading(f, { featureId: 'f1', role: 'planning', kind: 'planning' }, false)).toBe('Planning')
    expect(sessionHeading(f, { featureId: 'f1', taskId: 'b', role: 'implementer', kind: 'fixer' }, false)).toBe('Task 2 · Wire it · fixer')
    expect(sessionHeading(f, { featureId: 'f1', taskId: 'b', role: 'reviewer', kind: 'reviewer' }, true)).toBe('Task 2 · Wire it · reviewer (live)')
    expect(sessionHeading(f, undefined, false)).toBe('Export CSV')
    expect(sessionHeading(f, undefined, true)).toBe('Export CSV (live)')
  })
  it('origin lines', () => {
    expect(originLine({ featureId: 'f1', taskId: 'b', role: 'implementer', kind: 'implementer' }, f)).toBe('Export CSV · task 2 · implementer')
    expect(originLine({ featureId: 'f1', role: 'planning', kind: 'planning' }, f)).toBe('Export CSV · planning')
    expect(originLine({ featureId: 'f1', role: 'requirements', kind: 'requirements' }, f)).toBe('Export CSV · requirements')
    expect(originLine({ featureId: 'f1', role: 'planning', kind: 'planning' }, undefined)).toBe('A deleted feature')
  })
})

describe('planMarkdown', () => {
  it('writes each task with its labelled lines', () => {
    const md = planMarkdown([
      task({ id: 'b', order: 2, title: 'Second', dependsOn: ['a'], testFirst: 'A test', areas: ['web/x.ts', 'web/y.ts'] }),
      task({ id: 'a', order: 1, title: 'First' }),
    ])
    expect(md).toBe([
      '## 1. First', '**Now:** No export.', '**Want:** An export button.', '**Done when:** It downloads a CSV.',
      '',
      '## 2. Second', '**Now:** No export.', '**Want:** An export button.', '**Done when:** It downloads a CSV.',
      '**Test first:** A test', '**Areas:** `web/x.ts`, `web/y.ts`', '**Depends on:** 1',
    ].join('\n'))
  })
})

describe('askTitle', () => {
  const t = { title: 'T', now: '', want: '', doneWhen: '', areas: [] }
  const f = featureView()
  it('titles each ask kind', () => {
    expect(askTitle(f, { id: 'a', at: '', kind: 'task_request', messageId: 1, requestId: 'r', from: { featureId: 'f', taskId: 't1', title: 'BHCE' }, task: t, why: 'w' })).toBe('Task requested by BHCE')
    expect(askTitle(f, { id: 'a', at: '', kind: 'apply_calls', messageIds: [1], sessionId: 's', calls: [{ text: 'x' }, { text: 'y' }], edits: [] })).toBe('2 small changes to apply')
    expect(askTitle(f, { id: 'a', at: '', kind: 'apply_calls', messageIds: [1], sessionId: 's', calls: [{ text: 'x' }], edits: [] })).toBe('1 small change to apply')
    expect(askTitle(f, { id: 'a', at: '', kind: 'escalation', messageIds: [1], senders: ['A', 'B'], sessionId: 's', reasoning: '', suggestion: '', edits: [] })).toBe('A, B changed something this relies on')
    expect(askTitle(f, { id: 'a', at: '', kind: 'new_feature', requestId: 'r', taskId: 't', projectId: 'p', projectName: 'Web', task: t, why: '' })).toBe('No feature in Web for a request')
  })
})
