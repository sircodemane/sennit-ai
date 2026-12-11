import { describe, expect, it } from 'vitest'
import { MAX_SPEC_CHARS, MAX_SUMMARY_CHARS, allowedToolsFor, parseToolCall, toolDefs } from './tools.ts'

describe('role tools', () => {
  it('gives each role only its tools', () => {
    expect(toolDefs('planning').map((t) => t.name)).toEqual(['save_tasks', 'list_features', 'read_feature'])
    expect(allowedToolsFor('implementer')).toEqual(['mcp__sennit__finish_task', 'mcp__sennit__register_link', 'mcp__sennit__announce', 'mcp__sennit__request_task'])
    expect(parseToolCall('reviewer', 'finish_task', { summary: 'x' })).toEqual({ ok: false, error: expect.stringMatching(/no tool named finish_task/) })
  })
  it('validates arguments', () => {
    expect(parseToolCall('requirements', 'save_spec', { markdown: '  ' }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'report_review', { result: 'issues', issues: [] }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'report_review', { result: 'clean', issues: [{ file: 'a', problem: 'p', severity: 'important' }] }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'report_review', { result: 'clean', issues: [] })).toEqual({ ok: true, call: { tool: 'report_review', result: 'clean', issues: [] } })
  })
  it('enforces limits and shapes', () => {
    expect(parseToolCall('requirements', 'save_spec', { markdown: 'x'.repeat(MAX_SPEC_CHARS + 1) }).ok).toBe(false)
    expect(parseToolCall('requirements', 'save_spec', { markdown: '# spec' })).toEqual({ ok: true, call: { tool: 'save_spec', markdown: '# spec' } })
    expect(parseToolCall('implementer', 'finish_task', { summary: 'x'.repeat(MAX_SUMMARY_CHARS + 1) }).ok).toBe(false)
    expect(parseToolCall('implementer', 'finish_task', { summary: 'done' })).toEqual({ ok: true, call: { tool: 'finish_task', summary: 'done' } })
    expect(parseToolCall('planning', 'save_tasks', { tasks: 'no' }).ok).toBe(false)
    expect(parseToolCall('planning', 'save_tasks', null).ok).toBe(false)
    expect(parseToolCall('planning', 'save_tasks', { tasks: [{ key: 'a' }] }).ok).toBe(true)
    expect(parseToolCall('reviewer', 'report_review', { result: 'issues', issues: [{ file: '', problem: ' ', severity: 'minor' }] }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'report_review', { result: 'issues', issues: [{ file: '', problem: 'p', severity: 'bad' }] }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'report_review', { result: 'issues', issues: [{ file: '', problem: 'p', severity: 'minor' }] }).ok).toBe(true)
    expect(parseToolCall('reviewer', 'report_review', { result: 'maybe', issues: [] }).ok).toBe(false)
  })
  it('describes every tool with a closed schema', () => {
    for (const role of ['requirements', 'planning', 'implementer', 'reviewer', 'assessor'] as const)
      for (const t of toolDefs(role)) {
        expect(t.description.length).toBeGreaterThan(40)
        expect(t.inputSchema.additionalProperties).toBe(false)
      }
  })
})

describe('linking tools', () => {
  it('gives planners the read tools and implementers register_link', () => {
    expect(allowedToolsFor('planning')).toEqual(['mcp__sennit__save_tasks', 'mcp__sennit__list_features', 'mcp__sennit__read_feature'])
    expect(allowedToolsFor('requirements')).toEqual(['mcp__sennit__save_spec', 'mcp__sennit__list_features', 'mcp__sennit__read_feature'])
    expect(parseToolCall('implementer', 'register_link', { paths: [] })).toMatchObject({ ok: false })
  })
  it('parses the three tools', () => {
    expect(parseToolCall('planning', 'list_features', {})).toEqual({ ok: true, call: { tool: 'list_features' } })
    expect(parseToolCall('planning', 'read_feature', { featureId: 'f1' })).toEqual({ ok: true, call: { tool: 'read_feature', featureId: 'f1' } })
    expect(parseToolCall('planning', 'read_feature', { featureId: ' ' }).ok).toBe(false)
    expect(parseToolCall('implementer', 'register_link', { paths: ['go.work'] })).toEqual({ ok: true, call: { tool: 'register_link', paths: ['go.work'] } })
    expect(parseToolCall('implementer', 'register_link', { paths: ['a', ' '] }).ok).toBe(false)
    expect(parseToolCall('implementer', 'register_link', { paths: ['x'.repeat(500)] }).ok).toBe(false)
    expect(parseToolCall('implementer', 'register_link', { paths: Array.from({ length: 21 }, (_, i) => `f${i}`) }).ok).toBe(false)
    expect(parseToolCall('reviewer', 'list_features', {}).ok).toBe(false)
  })
})

describe('message tools', () => {
  const task = { title: 't', now: 'n', want: 'w', doneWhen: 'd', areas: ['a'] }
  it('gives implementers announce and request_task, and assessors their tools', () => {
    expect(allowedToolsFor('implementer')).toEqual(['mcp__sennit__finish_task', 'mcp__sennit__register_link', 'mcp__sennit__announce', 'mcp__sennit__request_task'])
    expect(allowedToolsFor('assessor')).toEqual(['mcp__sennit__report_assessment', 'mcp__sennit__list_features', 'mcp__sennit__read_feature', 'mcp__sennit__request_task'])
  })
  it('validates announce', () => {
    expect(parseToolCall('implementer', 'announce', { summary: ' ' }).ok).toBe(false)
    expect(parseToolCall('implementer', 'announce', { summary: 'renamed x' })).toEqual({ ok: true, call: { tool: 'announce', summary: 'renamed x' } })
  })
  it('validates request_task', () => {
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', projectId: 'p', task, why: 'w' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { task, why: 'w' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task: { ...task, want: '' }, why: 'w' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task, why: ' ' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task, why: 'w' })).toMatchObject({ ok: true, call: { tool: 'request_task', featureId: 'f' } })
  })
  it('validates report_assessment', () => {
    expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', taskEdits: [{ id: 't2', now: 'x' }] })).toEqual({ ok: false, error: 'Say in calls what each edit changes and why it is small.' })
    expect(parseToolCall('assessor', 'report_assessment', { result: 'escalate', reasoning: 'r' })).toMatchObject({ ok: false })
    expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', calls: [{ text: 'a\nb' }] })).toMatchObject({ ok: false })
    expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', taskEdits: [{ id: 't2', bogus: 1 }], calls: [{ text: 'c' }] })).toMatchObject({ ok: false })
    expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', calls: [{ text: 'used the new name', taskId: 't2' }], requests: [{ messageId: 3, size: 'small', note: 'n' }] }))
      .toMatchObject({ ok: true, call: { report: { result: 'absorbed', taskEdits: [], requests: [{ messageId: 3 }] } } })
    const r = parseToolCall('assessor', 'report_assessment', { result: 'absorbed', calls: [{ text: 'c' }], taskEdits: [{ id: 't2', now: 'x', want: undefined }] })
    expect(r).toMatchObject({ ok: true, call: { report: { taskEdits: [{ id: 't2', now: 'x' }] } } })
    if (r.ok && r.call.tool === 'report_assessment') expect('want' in r.call.report.taskEdits[0]!).toBe(false)
  })
  it('refuses sizing one message twice', () => {
    const requests = [{ messageId: 3, size: 'small', note: 'n' }, { messageId: 3, size: 'changes_plan', note: 'm' }]
    expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', requests })).toEqual({ ok: false, error: 'Size message 3 once.' })
  })
  it('caps the areas and dependsOn lists', () => {
    const many = Array.from({ length: 51 }, (_, i) => `a${i}`)
    const long = ['x'.repeat(501)]
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task: { ...task, areas: many }, why: 'w' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task: { ...task, areas: long }, why: 'w' })).toMatchObject({ ok: false })
    expect(parseToolCall('implementer', 'request_task', { featureId: 'f', task: { ...task, areas: many.slice(0, 50) }, why: 'w' })).toMatchObject({ ok: true })
    for (const k of ['areas', 'dependsOn']) {
      for (const v of [many, long]) {
        expect(parseToolCall('assessor', 'report_assessment', { result: 'absorbed', calls: [{ text: 'c' }], taskEdits: [{ id: 't2', [k]: v }] })).toMatchObject({ ok: false })
      }
    }
  })
})
