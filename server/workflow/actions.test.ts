import { describe, expect, it } from 'vitest'
import { parseFeatureAction } from './actions.ts'

describe('parseFeatureAction', () => {
  it('parses actions and refuses unknown ones', () => {
    expect(parseFeatureAction({ type: 'approve', taskId: 't1' })).toEqual({ type: 'approve', taskId: 't1' })
    expect(() => parseFeatureAction({ type: 'merge' })).toThrow(/type must be one of/)
    expect(() => parseFeatureAction({})).toThrow(/type must be one of: /)
    expect(() => parseFeatureAction({ type: 'request_changes', taskId: 't1' })).toThrow('note must be text.')
    expect(() => parseFeatureAction([])).toThrow(/JSON object/)
  })

  it('takes the optional fields of each type', () => {
    expect(parseFeatureAction({ type: 'plan_it' })).toEqual({ type: 'plan_it' })
    expect(parseFeatureAction({ type: 'push' })).toEqual({ type: 'push' })
    expect(parseFeatureAction({ type: 'replan', confirmReplace: true })).toEqual({ type: 'replan', confirmReplace: true })
    expect(parseFeatureAction({ type: 'replan' })).toEqual({ type: 'replan' })
    expect(parseFeatureAction({ type: 'retry' })).toEqual({ type: 'retry' })
    expect(parseFeatureAction({ type: 'retry', taskId: 't2' })).toEqual({ type: 'retry', taskId: 't2' })
    expect(parseFeatureAction({ type: 'dismiss_assessor' })).toEqual({ type: 'dismiss_assessor' })
    expect(parseFeatureAction({ type: 'request_changes', taskId: 't1', note: 'fix' })).toEqual({ type: 'request_changes', taskId: 't1', note: 'fix' })
    expect(() => parseFeatureAction({ type: 'skip' })).toThrow('taskId must be text.')
    expect(() => parseFeatureAction({ type: 'replan', confirmReplace: 'yes' })).toThrow('confirmReplace must be true or false.')
  })

  it('wants tasks as an array and leaves their contents to the runner', () => {
    const tasks = [{ title: 'a' }]
    expect(parseFeatureAction({ type: 'set_tasks', tasks })).toEqual({ type: 'set_tasks', tasks })
    expect(() => parseFeatureAction({ type: 'set_tasks', tasks: 'x' })).toThrow('tasks must be a list.')
    expect(() => parseFeatureAction({ type: 'set_tasks' })).toThrow('tasks must be a list.')
  })
})

describe('parseFeatureAction dependencies and asks', () => {
  it('parses start_task, remove_dependency and answer_ask', () => {
    expect(parseFeatureAction({ type: 'start_task', taskId: 't2' })).toEqual({ type: 'start_task', taskId: 't2' })
    expect(parseFeatureAction({ type: 'remove_dependency', taskId: 't2', ref: 'f/t1' })).toEqual({ type: 'remove_dependency', taskId: 't2', ref: 'f/t1' })
    expect(parseFeatureAction({ type: 'answer_ask', askId: 'a', answer: 'decline', note: 'no' })).toEqual({ type: 'answer_ask', askId: 'a', answer: 'decline', note: 'no' })
    expect(parseFeatureAction({ type: 'answer_ask', askId: 'a', answer: 'accept' })).toEqual({ type: 'answer_ask', askId: 'a', answer: 'accept' })
    expect(() => parseFeatureAction({ type: 'answer_ask', askId: 'a', answer: 'maybe' })).toThrow('answer must be accept or decline.')
  })
})
