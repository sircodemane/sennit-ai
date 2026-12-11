import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Feature, ReviewRecord, Task } from '../../shared/workflow.ts'
import type { Db } from '../db/db.ts'
import { featureDir } from '../paths.ts'
import { openTestDb } from '../../test/db.ts'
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
let db: Db
let cleanup: () => Promise<void>
beforeEach(async () => { const t = await tmpHome(); home = t.dir; cleanup = t.cleanup; db = openTestDb() })
afterEach(async () => { vi.restoreAllMocks(); db.close(); await cleanup() })

it('slugifies titles', () => {
  expect(slugify('Add CSV export (v2)!')).toBe('add-csv-export-v2')
  expect(slugify('日本語')).toBe('feature')
  expect(slugify('x'.repeat(60))).toHaveLength(40)
  expect(slugify(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39))
})

describe('FeatureStore', () => {
  it('creates, saves and loads a feature with its tasks', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, 'From Jira: ...')
    await store.save({ ...feature, phase: 'planning' }, [task])
    expect(await store.loadAll()).toEqual([{ feature: { ...feature, phase: 'planning' }, tasks: [task] }])
    expect(await store.readStart(feature)).toBe('From Jira: ...')
  })
  it('reads a task parked before the kind was kept as a parked implementer', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, '')
    const legacy = { ...task, status: 'blocked', parked: true } as unknown as Task
    await store.save(feature, [legacy, { ...task, id: 't2', order: 2, parked: 'fixer' }])
    const [loaded] = await store.loadAll()
    expect(loaded.tasks.map((t) => t.parked)).toEqual(['implementer', 'fixer'])
  })
  it('loads nothing from an empty home and reads missing start as empty', async () => {
    const store = new FeatureStore(db)
    expect(await store.loadAll()).toEqual([])
    expect(await store.readStart(feature)).toBe('')
    expect(await store.readSpec(feature)).toBeUndefined()
  })
  it('keeps earlier spec versions', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, '')
    expect(await store.saveSpec(feature, 'one')).toBe(1)
    expect(await store.saveSpec({ ...feature, specVersion: 1 }, 'two')).toBe(2)
    const f2 = { ...feature, specVersion: 2 }
    expect(await store.readSpec(f2)).toBe('two')
    expect(await store.readSpec(f2, 1)).toBe('one')
    expect(await store.readSpec(f2, 5)).toBeUndefined()
  })
  it('saveSpec overwrites a leftover row for the next version', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, '')
    db.prepare("INSERT INTO specs (feature_id, version, markdown) VALUES ('f1', 1, 'stale')").run()
    expect(await store.saveSpec(feature, 'fresh')).toBe(1)
    expect(await store.readSpec(feature, 1)).toBe('fresh')
  })
  it('writes and reads reviews in order', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, '')
    expect(await store.writeReview(feature, 't1', review(1, 2))).toBe('t1-1-2.json')
    await store.writeReview(feature, 't1', review(1, 1))
    await store.writeReview(feature, 't1', review(2, 1))
    await store.writeReview(feature, 't10', review(1, 1))
    expect((await store.readReviews(feature, 't1')).map((r) => [r.pass, r.round])).toEqual([[1, 1], [1, 2], [2, 1]])
    expect(await store.readReviews(feature, 't9')).toEqual([])
  })
  it('removes the feature', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, 's')
    await store.remove(feature)
    expect(await store.loadAll()).toEqual([])
  })
  it('save is atomic', async () => {
    const store = new FeatureStore(db)
    const a = { ...task, id: 'a' }
    const b = { ...task, id: 'b', order: 2 }
    const c = { ...task, id: 'c' }
    await store.save(feature, [a, b])
    db.exec("CREATE TEMP TRIGGER boom BEFORE INSERT ON tasks WHEN NEW.id = 'c' BEGIN SELECT RAISE(ABORT, 'boom'); END")
    await expect(store.save({ ...feature, phase: 'planning' }, [a, c])).rejects.toThrow('boom')
    expect(await store.loadAll()).toEqual([{ feature, tasks: [a, b] }])
  })
  it('save keeps the starting text and specs', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, 'hello')
    await store.saveSpec(feature, 'the spec')
    const f1 = { ...feature, specVersion: 1 }
    await store.save(f1, [task])
    expect(await store.readStart(f1)).toBe('hello')
    expect(await store.readSpec(f1)).toBe('the spec')
  })
  it('remove cascades and keeps old folders', async () => {
    const store = new FeatureStore(db)
    const dir = featureDir(home, feature.projectId, feature.id)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'feature.json'), '{}')
    await store.create(feature, 's')
    await store.saveSpec(feature, 'x')
    await store.save(feature, [task])
    await store.writeReview(feature, 't1', review(1, 1))
    await store.remove(feature)
    for (const t of ['specs', 'tasks', 'reviews']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE feature_id = ?`).get(feature.id)).toEqual({ n: 0 })
    }
    expect((await fs.stat(path.join(dir, 'feature.json'))).isFile()).toBe(true)
  })
  it('reviews survive a task save', async () => {
    const store = new FeatureStore(db)
    await store.create(feature, 's')
    await store.writeReview(feature, 't1', review(1, 1))
    await store.save(feature, [task])
    expect(await store.readReviews(feature, 't1')).toEqual([review(1, 1)])
  })
})
