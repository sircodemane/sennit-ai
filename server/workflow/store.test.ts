import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Feature, ReviewRecord, Task } from '../../shared/workflow.ts'
import { featureDir } from '../paths.ts'
import { tmpHome } from '../../test/helpers.ts'
import { FeatureStore, slugify } from './store.ts'

const feature: Feature = {
  id: 'f1', projectId: 'p1', title: 'Add CSV export', slug: 'add-csv-export', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  phase: 'requirements', specVersion: 0, tasksEdited: false, planningSessionIds: [],
}
const task: Task = {
  id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [],
}
const review = (pass: number, round: number): ReviewRecord => ({ pass, round, sessionId: 's', result: 'clean', issues: [], at: '2026-01-01T00:00:00Z' })

let home: string
let cleanup: () => Promise<void>
beforeEach(async () => { const t = await tmpHome(); home = t.dir; cleanup = t.cleanup })
afterEach(async () => { vi.restoreAllMocks(); await cleanup() })

it('slugifies titles', () => {
  expect(slugify('Add CSV export (v2)!')).toBe('add-csv-export-v2')
  expect(slugify('日本語')).toBe('feature')
  expect(slugify('x'.repeat(60))).toHaveLength(40)
  expect(slugify(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39))
})

describe('FeatureStore', () => {
  it('creates, saves and loads a feature with its tasks', async () => {
    const store = new FeatureStore(home)
    await store.create(feature, 'From Jira: ...')
    await store.save({ ...feature, phase: 'planning' }, [task])
    expect(await store.loadAll()).toEqual([{ feature: { ...feature, phase: 'planning' }, tasks: [task] }])
    expect(await store.readStart(feature)).toBe('From Jira: ...')
  })
  it('loads nothing from an empty home and reads missing start as empty', async () => {
    const store = new FeatureStore(home)
    expect(await store.loadAll()).toEqual([])
    expect(await store.readStart(feature)).toBe('')
    expect(await store.readSpec(feature)).toBeUndefined()
  })
  it('keeps earlier spec versions', async () => {
    const store = new FeatureStore(home)
    expect(await store.saveSpec(feature, 'one')).toBe(1)
    expect(await store.saveSpec({ ...feature, specVersion: 1 }, 'two')).toBe(2)
    const f2 = { ...feature, specVersion: 2 }
    expect(await store.readSpec(f2)).toBe('two')
    expect(await store.readSpec(f2, 1)).toBe('one')
    expect(await store.readSpec(f2, 5)).toBeUndefined()
  })
  it('skips a feature folder whose JSON is broken, with one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = new FeatureStore(home)
    await store.create(feature, 's')
    await fs.writeFile(path.join(featureDir(home, feature.projectId, feature.id), 'feature.json'), '{')
    expect(await new FeatureStore(home).loadAll()).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  })
  it('writes and reads reviews in order', async () => {
    const store = new FeatureStore(home)
    expect(await store.writeReview(feature, 't1', review(1, 2))).toBe('t1-1-2.json')
    await store.writeReview(feature, 't1', review(1, 1))
    await store.writeReview(feature, 't1', review(2, 1))
    await store.writeReview(feature, 't10', review(1, 1))
    expect((await store.readReviews(feature, 't1')).map((r) => [r.pass, r.round])).toEqual([[1, 1], [1, 2], [2, 1]])
    expect(await store.readReviews(feature, 't9')).toEqual([])
  })
  it('removes the feature folder', async () => {
    const store = new FeatureStore(home)
    await store.create(feature, 's')
    await store.remove(feature)
    expect(await store.loadAll()).toEqual([])
  })
})
