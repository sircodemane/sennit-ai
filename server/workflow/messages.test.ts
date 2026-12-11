import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Feature, ReviewRecord, StreamMessage, Task } from '../../shared/workflow.ts'
import { messageLine } from './stream.ts'
import { DIFF_INLINE_CHARS, PROMPTS_DIR, briefPath, firstMessage } from './messages.ts'
import { allowedToolsFor } from './tools.ts'

const feature: Feature = {
  id: 'f1', projectId: 'p1', title: 'Dark mode', slug: 'dark-mode', createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z',
  phase: 'running', specVersion: 1, tasksEdited: false, planningSessionIds: [],
  clone: { branch: 'sennit/dark-mode', path: '/w', sessionCwd: '/w', baseCommit: 'abc' },
}
const task: Task = {
  id: 't2', order: 2, title: 'Theme toggle', now: 'No toggle exists.', want: 'A toggle in the header.', doneWhen: 'Clicking it flips the theme.',
  testFirst: 'toggle.test.ts: clicking flips data-theme', areas: ['web/Header.tsx'], dependsOn: [],
  status: 'implementing', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
}
const earlier: Task = { ...task, id: 't1', order: 1, title: 'Theme tokens', status: 'approved', summary: 'Added CSS variables.' }
const review: ReviewRecord = {
  pass: 1, round: 1, sessionId: 's', result: 'issues', at: '2026-12-08T00:00:00Z',
  issues: [{ file: 'a.ts', problem: 'off by one', severity: 'important' }, { file: 'b.ts', problem: 'name', severity: 'minor' }],
}

describe('briefs', () => {
  it('lives next to this module', () => {
    expect(briefPath('planning')).toBe(path.join(PROMPTS_DIR, 'planning.md'))
  })
  it.each(['requirements', 'planning', 'implementer', 'reviewer'] as const)('the %s brief exists, names its tools and its sources', async (role) => {
    const text = await fs.readFile(briefPath(role), 'utf8')
    expect(text).toMatch(/^<!-- adapted from superpowers 7\.0\.2: /)
    for (const tool of allowedToolsFor(role)) expect(text).toContain(tool)
    expect(text).toMatch(/Skill tool/)
    expect(text).toMatch(/ToolSearch/)
    const body = text.slice(text.indexOf('\n'))
    expect(body).not.toMatch(/human partner|docs\/superpowers|subagent|superpowers:/i)
  })
  it('the reviewer brief claims no tests ran before it; it runs focused ones itself when they matter', async () => {
    const text = await fs.readFile(briefPath('reviewer'), 'utf8')
    expect(text).not.toMatch(/tests already ran/i)
    expect(text).toMatch(/The implementer reports that it ran the tests/)
    expect(text).toMatch(/run the focused tests yourself/)
  })
  it('the implementer brief says what a fixer message holds, which has no spec or earlier tasks', async () => {
    const text = await fs.readFile(briefPath('implementer'), 'utf8')
    expect(text).toMatch(/If you are fixing a review, the first message gives the task and the review's issues instead, with no spec and no earlier tasks/)
    const fixer = firstMessage('fixer', { feature, task: { ...task, status: 'fixing' }, review, spec: '# Spec', earlier: [earlier] })
    expect(fixer).not.toMatch(/## Spec|## Earlier tasks/)
  })
  it('THIRD_PARTY_NOTICES carries the MIT notice', async () => {
    const text = await fs.readFile('THIRD_PARTY_NOTICES.md', 'utf8')
    expect(text).toMatch(/Copyright \(c\) 2025 Jesse Vincent/)
    expect(text).toContain('https://github.com/obra/superpowers')
  })
})

describe('firstMessage', () => {
  it('requirements gets the title and starting point', () => {
    expect(firstMessage('requirements', { feature, startText: 'Make it dark' })).toBe('# Feature: Dark mode\n\n## Starting point\n\nMake it dark\n')
    expect(firstMessage('requirements', { feature })).toContain('## Starting point\n\n(none given)')
  })
  it('planning gets the spec', () => {
    expect(firstMessage('planning', { feature, spec: '# Spec\nbody' })).toBe('# Feature: Dark mode\n\n## Spec\n\n# Spec\nbody\n')
  })
  it('the implementer gets the task, earlier tasks and the spec, and the closing line', () => {
    const m = firstMessage('implementer', { feature, task, earlier: [earlier], spec: 'SPEC' })
    expect(m.startsWith('# Task 2: Theme toggle\n')).toBe(true)
    const order = ['## Now', '## Want', '## Done when', '## Test first', '## Areas', '## Earlier tasks', '## Spec'].map((h) => m.indexOf(h))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(m).toContain('- web/Header.tsx')
    expect(m).toContain('- Theme tokens: Added CSS variables.')
    expect(m).not.toContain('## Requested changes')
    expect(m.trimEnd().endsWith('Work in this folder on branch sennit/dark-mode. When done, call mcp__sennit__finish_task with a short summary.')).toBe(true)
  })
  it('the implementer leaves out empty optional sections', () => {
    const m = firstMessage('implementer', { feature, task: { ...task, testFirst: undefined, areas: [] }, earlier: [], spec: 'SPEC' })
    expect(m).not.toContain('## Test first')
    expect(m).not.toContain('## Areas')
    expect(m).not.toContain('## Earlier tasks')
  })
  it('the implementer after Request changes gets the note and the change so far', () => {
    const m = firstMessage('implementer', {
      feature, task: { ...task, pass: 2, note: 'Use the system setting too.' }, spec: 'SPEC',
      diff: { command: 'git diff a..HEAD', text: '+toggle' },
    })
    expect(m).toContain('## Requested changes\n\nUse the system setting too.')
    expect(m).toContain('## The change so far')
    expect(m).toContain('git diff a..HEAD')
    expect(m).toContain('```diff\n+toggle')
    expect(m.indexOf('## Requested changes')).toBeLessThan(m.indexOf('Work in this folder'))
  })
  it('the fixer gets every issue with its severity', () => {
    const m = firstMessage('fixer', { feature, task, review, earlier: [earlier], spec: 'SPEC' })
    expect(m).toContain('## Review issues to fix')
    expect(m).toContain('- [important] a.ts: off by one')
    expect(m).toContain('- [minor] b.ts: name')
    expect(m).toContain('Fix the important issues; fix minor ones if they are quick. Then commit and call mcp__sennit__finish_task.')
    expect(m).not.toContain('## Earlier tasks')
    expect(m).not.toContain('## Spec')
    expect(m).toContain('## Want')
  })
  it('the reviewer gets the diff inline only when it is small', () => {
    const small = firstMessage('reviewer', { feature, task, diff: { command: 'git diff a..b', text: '+x' } })
    expect(small.startsWith('# Review task 2: Theme toggle\n')).toBe(true)
    expect(small).toContain('## Want')
    expect(small).toContain('## Done when')
    expect(small).toContain('## The change\n\nRun `git diff a..b` to see it.')
    expect(small).toContain('```diff\n+x')
    expect(small.trimEnd().endsWith('Call mcp__sennit__report_review when done.')).toBe(true)
    const big = firstMessage('reviewer', { feature, task, diff: { command: 'git diff a..b', text: 'x'.repeat(DIFF_INLINE_CHARS + 1) } })
    expect(big).toContain('The diff is too large to include; run the command above.')
    expect(big).not.toContain('```diff')
    const edge = firstMessage('reviewer', { feature, task, diff: { command: 'git diff a..b', text: 'x'.repeat(DIFF_INLINE_CHARS) } })
    expect(edge).toContain('```diff')
  })
})

describe('Linked work', () => {
  const snap = { ref: 'u/t1', mode: 'snapshot' as const, commit: 'abcdef1234567', upstreamTitle: 'DAWGS', upstreamBranch: 'sennit/q', path: 'C:/h/snapshots/u/abcdef123456' }
  it('implementers get a Linked work section with the snapshot path and the rule', () => {
    const m = firstMessage('implementer', { feature, task, earlier: [], spec: 'S', links: [snap] })
    expect(m).toContain('## Linked work')
    expect(m).toContain('DAWGS (branch sennit/q, commit abcdef1): a read-only copy is at C:/h/snapshots/u/abcdef123456.')
    expect(m).toContain('mcp__sennit__register_link')
    expect(m).toContain('If you already have link files from an earlier task, update them to the path above.')
    expect(m).toContain('If the only way to link is to edit a tracked file, stop and say so instead: Sennit will ask the person.')
    expect(m.indexOf('## Linked work')).toBeGreaterThan(m.indexOf('## Done when'))
  })
  it('says how a submodule and a stack are available, and fixers get it too', () => {
    const links = [{ ...snap, submodule: 'vendor/q' }, { ref: 'v/t1', mode: 'stack' as const, commit: '1234567abcdef', upstreamTitle: 'Core', upstreamBranch: 'sennit/c' }]
    const m = firstMessage('fixer', { feature, task, review, links })
    expect(m).toContain('a read-only copy is at C:/h/snapshots/u/abcdef123456. The submodule vendor/q is this repo: check it out at abcdef1 (fetch it from C:/h/snapshots/u/abcdef123456).')
    expect(m).toContain('Core (branch sennit/c, commit 1234567): already merged into this branch.')
  })
  it('is left out without links, and for other roles', () => {
    expect(firstMessage('implementer', { feature, task, earlier: [], spec: 'S', links: [] })).not.toContain('Linked work')
    expect(firstMessage('reviewer', { feature, task, diff: { command: 'git diff', text: 'x' }, links: [snap] })).not.toContain('Linked work')
  })
})

describe('connected-workstream sections', () => {
  const msg = (id: number, from: string, body: StreamMessage['body']): StreamMessage => ({ id, at: '2026-12-10T00:00:00Z', from: { featureId: `f-${from}`, title: from }, trail: [`f-${from}`], body })
  const request = msg(5, 'DAWGS', { kind: 'task_request', requestId: 'r1', fromTaskId: 't9', why: 'We need the option.', task: { title: 'Add option', now: 'No option.', want: 'An option.', doneWhen: 'It works.', testFirst: 'opt.test.ts', areas: ['a/b.go'] } })
  const approved = msg(7, 'DAWGS', { kind: 'approved', taskId: 't3', taskTitle: 'Rename Run', summary: 'Renamed Query.Run to Query.Execute.', files: ['q.go'] })
  const repoWork = [{ title: 'Auth', phase: 'running', areas: ['server/auth'], changedFiles: ['server/auth/a.ts'] }]

  it('planners see messages and other work in the repo', () => {
    const m = firstMessage('planning', { feature, spec: 'S', fromOthers: [request, approved], repoWork })
    expect(m).toContain('## From other features')
    expect(m).toContain(`- ${messageLine(request)}`)
    expect(m).toContain("Requested tasks join this feature only if the person accepts them; Sennit adds them. Don't plan them yourself; plan around them.")
    expect(m).toContain('## Other work in this repo')
    expect(m).toContain('- Auth (running). Plans: server/auth. Changed so far: server/auth/a.ts.')
    expect(firstMessage('planning', { feature, spec: 'S', fromOthers: [approved] })).not.toContain("Don't plan them yourself")
    expect(firstMessage('planning', { feature, spec: 'S', repoWork: [{ title: 'X', phase: 'planned', areas: [], changedFiles: [] }] }))
      .toContain('- X (planned). Plans: nothing listed. Changed so far: nothing.')
  })
  it('implementers and fixers see what other features said', () => {
    expect(firstMessage('implementer', { feature, spec: 'S', task, fromOthers: [approved] })).toContain('## From other features')
    expect(firstMessage('fixer', { feature, task, review, fromOthers: [approved] })).toContain(`- ${messageLine(approved)}`)
    expect(firstMessage('implementer', { feature, spec: 'S', task })).not.toContain('## From other features')
  })
  it('implementers and fixers are told which features they can ask, by id', () => {
    const askable = [{ id: 'f-1', title: 'DAWGS', project: 'dawgs' }, { id: 'f-2', title: 'Auth', project: 'web' }]
    const want = '## Features you can ask\n\n- DAWGS (dawgs): f-1\n- Auth (web): f-2\n\nUse these ids as featureId in mcp__sennit__request_task.'
    expect(firstMessage('implementer', { feature, spec: 'S', task, askable })).toContain(want)
    expect(firstMessage('fixer', { feature, task, review, askable })).toContain(want)
    expect(firstMessage('implementer', { feature, spec: 'S', task, askable: [] })).not.toContain('## Features you can ask')
    expect(firstMessage('reviewer', { feature, task, diff: { command: 'git diff', text: 'x' }, askable })).not.toContain('## Features you can ask')
  })
  it('an implementer picking up a parked task sees its summary and declined requests', () => {
    const parked: Task = { ...task, summary: 'Did half.', requested: [
      { id: 'q1', projectId: 'p1', targetTitle: 'DAWGS', title: 'Add option', state: 'declined', note: 'out of scope' },
      { id: 'q2', projectId: 'p1', targetTitle: 'Other', title: 'Wait', state: 'pending' },
    ] }
    const m = firstMessage('implementer', { feature, spec: 'S', task: parked })
    expect(m).toContain('## Picking up')
    expect(m).toContain('You or an earlier session already worked on this task. Its summary:')
    expect(m).toContain('Did half.')
    expect(m).toContain('DAWGS declined "Add option": out of scope. Carry on without it, or say why you can\'t.')
    expect(m).not.toContain('Other declined')
    expect(firstMessage('implementer', { feature, spec: 'S', task })).not.toContain('## Picking up')
  })
  it('reviewers see what the implementer was told', () => {
    const m = firstMessage('reviewer', { feature, task, diff: { command: 'git diff', text: 'x' }, fromOthers: [approved] })
    expect(m).toContain('## What the implementer was told by other features')
    expect(m).toContain(`- ${messageLine(approved)}`)
  })
  it('the assessor gets its feature, the messages and the running task', () => {
    const waiting: Task = { ...task, id: 't3', order: 3, title: 'Wire it', status: 'waiting' as Task['status'] }
    const running: Task = { ...task, status: 'implementing' }
    const m = firstMessage('assessor', { feature, spec: 'S', assess: { tasks: [running, waiting], messages: [{ ...approved, diff: { command: 'git diff a..b', text: '+renamed' } }, request], running } })
    expect(m).toMatch(/^# Assess messages for: Dark mode/)
    expect(m).toContain('## This feature\n\nrunning. Tasks, in order:')
    expect(m).toContain('- task 2 [implementing] Theme toggle (id t2). Want: A toggle in the header.. Areas: web/Header.tsx. Summary: —')
    expect(m).toContain('## Spec\n\nS')
    expect(m).toContain('### 1. approved from DAWGS (message 7)')
    expect(m).toContain('+renamed')
    expect(m).toContain('### 2. task_request from DAWGS (message 5)')
    expect(m).toContain('Add option')
    expect(m).toContain('We need the option.')
    expect(m).toContain('opt.test.ts')
    expect(m).toContain('## Running now')
    expect(m).toContain('Task 2 "Theme toggle" is running in a session. If it must hear about a message before it finishes, put what to tell it in tellRunning.')
    expect(m).toContain('mcp__sennit__report_assessment')
    expect(firstMessage('assessor', { feature, assess: { tasks: [], messages: [approved] } })).toContain('(no spec saved)')
    expect(firstMessage('assessor', { feature, assess: { tasks: [], messages: [approved] } })).not.toContain('## Running now')
  })
  it('the assessor brief names its tools and the sorting rule', async () => {
    const text = await fs.readFile(briefPath('assessor'), 'utf8')
    for (const tool of allowedToolsFor('assessor')) expect(text).toContain(tool)
    expect(text).toMatch(/Skill tool/)
    expect(text).toMatch(/ToolSearch/)
    expect(text).toContain('When unsure, escalate.')
    expect(text).toContain('DAWGS renamed `Query.Run` to `Query.Execute`')
    expect(text).toContain('DAWGS dropped the option this feature\'s task 2 needs')
  })
  it('the planning and implementer briefs cover other features', async () => {
    expect(await fs.readFile(briefPath('planning'), 'utf8')).toContain('## Other work in this repo')
    expect(await fs.readFile(briefPath('implementer'), 'utf8')).toContain('## Other features')
  })
})
